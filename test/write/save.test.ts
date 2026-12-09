import { describe, expect, it } from 'vitest';

import { listAudit } from '../../src/store/audit';
import { getPage } from '../../src/store/pages';
import { anonymousReader, type Reader } from '../../src/store/types';
import { archivePage, editorTarget, saveRevision, WriteError, type SaveInput, type Saved } from '../../src/store/write';
import { asRepo, archive } from '../archive';
import { operator, readerAt, seed, writer } from '../store/fixtures';

/** A `page:write` + `page:classify` reader, for the classification rules. */
const classifier = (clearance: number): Reader => ({
  kind: 'user',
  sub: 'classifier',
  clearance,
  perms: ['page:write', 'page:classify'],
});

const failure = async (run: Promise<unknown>): Promise<WriteError> => {
  try {
    await run;
  } catch (error) {
    if (error instanceof WriteError) return error;
    throw error;
  }
  throw new Error('expected the write to fail');
};

/**
 * Tests in one file share the ephemeral D1 (it is reset per file, not per test),
 * so each test owns its own path and the audit assertions are filtered down to
 * the write under test.
 */
const save = (reader: Reader, overrides: Partial<SaveInput> = {}): Promise<Saved> =>
  saveRevision(reader, {
    path: '/public',
    title: 'Public',
    level: 1,
    order: 1,
    description: '',
    body_md: 'edited body',
    base_revision_id: null,
    ...overrides,
  });

/** A fresh page at `path` with one revision, as its first save leaves it. */
const freshPage = (path: string, reader: Reader = writer(1)): Promise<Saved> =>
  saveRevision(reader, {
    path,
    title: path,
    level: 1,
    order: 0,
    description: '',
    body_md: `body of ${path}`,
    base_revision_id: null,
  });

const head = async (reader: Reader, path = '/public') => (await editorTarget(reader, path))?.head_revision_id ?? null;

describe('save (§6, K9)', () => {
  it('creates a page on a first save, and the head is the new draft', async () => {
    await seed();
    const saved = await freshPage('/fresh');

    expect(saved.created).toBe(true);
    const target = await editorTarget(writer(1), '/fresh');
    expect(target?.head_revision_id).toBe(saved.revision_id);
    expect(target?.body_md).toBe('body of /fresh');
    expect(target?.level).toBe(1);
    // A draft is invisible to readers without page:write (§2).
    expect(await getPage(anonymousReader, '/fresh')).toBeNull();
  });

  it('advances the head of a published page and leaves the published copy alone', async () => {
    await seed();
    const published = await getPage(anonymousReader, '/public');

    const saved = await save(writer(1), { base_revision_id: await head(writer(1)), body_md: 'new draft body' });

    expect(saved.revision_id).not.toBe(published!.revision_id);
    expect(await getPage(anonymousReader, '/public')).toMatchObject({
      revision_id: published!.revision_id,
      body_md: 'A public page.',
      title: 'Public',
    });
    expect((await editorTarget(writer(1), '/public'))?.body_md).toBe('new draft body');
  });

  it('answers a stale base with 409 and the current head (K9)', async () => {
    await seed();
    const base = await head(writer(1));
    await save(writer(1), { base_revision_id: base, body_md: 'first' });

    const error = await failure(save(writer(1), { base_revision_id: base, body_md: 'second' }));
    expect(error.status).toBe(409);
    expect(error.head?.body_md).toBe('first');
  });

  it('gives exactly one 200 and one 409 for two concurrent saves at one base (K9)', async () => {
    await seed();
    const base = await head(writer(1));

    const results = await Promise.allSettled([
      save(writer(1), { base_revision_id: base, body_md: 'a' }),
      save(writer(1), { base_revision_id: base, body_md: 'b' }),
    ]);

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.filter((result) => result.status === 'rejected') as PromiseRejectedResult[];
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toBeInstanceOf(WriteError);
    expect(rejected[0].reason.status).toBe(409);
    // Whatever the answer, the head is one of the two bodies, never a blend.
    expect(await editorTarget(writer(1), '/public')).toMatchObject({ body_md: expect.stringMatching(/^[ab]$/) });
  });

  it('gives exactly one 200 and one 409 for two concurrent first saves (K9)', async () => {
    await seed();
    const results = await Promise.allSettled([
      saveRevision(writer(1), {
        path: '/race',
        title: 'Race',
        level: 1,
        order: 0,
        description: '',
        body_md: 'a',
        base_revision_id: null,
      }),
      saveRevision(writer(1), {
        path: '/race',
        title: 'Race',
        level: 1,
        order: 0,
        description: '',
        body_md: 'b',
        base_revision_id: null,
      }),
    ]);

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect((results.find((result) => result.status === 'rejected') as PromiseRejectedResult).reason.status).toBe(409);
  });

  it('refuses a level above the writer’s clearance (§6)', async () => {
    await seed();
    const error = await failure(save(writer(2), { base_revision_id: await head(writer(2)), level: 3 }));

    expect(error.status).toBe(403);
    // Nothing was written: the head is still the level it was.
    expect((await editorTarget(writer(2), '/public'))?.level).toBe(1);
  });

  it('refuses a level change without page:classify (§6)', async () => {
    await seed();
    // Raising 1 → 2 is within a clearance-2 writer’s reach, but not its perms.
    const error = await failure(save(writer(2), { base_revision_id: await head(writer(2)), level: 2 }));
    expect(error.status).toBe(403);
  });

  it('audits the level change with both levels, in the same write', async () => {
    await seed();
    const saved = await saveRevision(classifier(4), {
      path: '/public',
      title: 'Public',
      level: 2,
      order: 1,
      description: '',
      body_md: 'A public page.',
      base_revision_id: await head(classifier(4)),
    });

    expect((await editorTarget(classifier(4), '/public'))?.level).toBe(2);

    const rows = await listAudit(operator(), 500);
    const marked = rows.filter((row) => row.action === 'classify');
    expect(marked).toHaveLength(1);
    expect(marked[0]).toMatchObject({ page_id: saved.page_id, revision_id: saved.revision_id, from_level: 1, to_level: 2 });
  });

  it('audits a plain save as well (K12)', async () => {
    await seed();
    const page = await freshPage('/plain-save');
    const saved = await saveRevision(writer(1), {
      path: '/plain-save',
      title: '/plain-save',
      level: 1,
      order: 0,
      description: '',
      body_md: 'second body',
      base_revision_id: page.revision_id,
    });

    const rows = await listAudit(operator(), 500);
    const marked = rows.filter((row) => row.action === 'save' && row.revision_id === saved.revision_id);
    expect(marked).toHaveLength(1);
    expect(marked[0]).toMatchObject({ from_level: 1, to_level: 1 });
  });

  it('writes no audit row for a refused save (K12)', async () => {
    await seed();
    const before = (await listAudit(operator(), 500)).length;
    await failure(save(writer(2), { base_revision_id: await head(writer(2)), level: 3 }));

    expect((await listAudit(operator(), 500)).length).toBe(before);
  });

  it('is read-only for a page synced from git (§6)', async () => {
    await seed();
    const page = await freshPage('/from-git');
    await asRepo('/from-git');

    const error = await failure(save(writer(1), { path: '/from-git', base_revision_id: page.revision_id }));
    expect(error.status).toBe(409);
    expect(error.message).toMatch(/read-only/);
  });

  it('treats an archived page as a miss (K2)', async () => {
    await seed();
    const page = await freshPage('/gone');
    await archive('/gone');

    expect(await editorTarget(writer(1), '/gone')).toBeNull();
    expect((await failure(save(writer(1), { path: '/gone', base_revision_id: page.revision_id }))).status).toBe(404);
  });

  it('needs page:write', async () => {
    await seed();
    expect((await failure(save(readerAt(4)))).status).toBe(403);
    expect((await failure(save(anonymousReader))).status).toBe(403);
  });

  it('hides the head of a page above the writer’s clearance (K2)', async () => {
    await seed();
    // /secret's head is level 4.
    expect(await editorTarget(writer(2), '/secret')).toBeNull();
    expect((await failure(save(writer(2), { path: '/secret', base_revision_id: null }))).status).toBe(404);
  });

  it('archives with space:manage, audits it, and hides the page (§2)', async () => {
    await seed();
    const page = await freshPage('/shelved');
    const manager: Reader = { kind: 'user', sub: 'manager', clearance: 4, perms: ['page:write', 'space:manage'] };

    await archivePage(manager, '/shelved');
    expect(await editorTarget(manager, '/shelved')).toBeNull();

    const rows = await listAudit(operator(), 500);
    const archived = rows.filter((row) => row.action === 'archive' && row.page_id === page.page_id);
    expect(archived).toHaveLength(1);
    expect(archived[0]).toMatchObject({ revision_id: page.revision_id, from_level: 1 });

    // Already archived is a miss to a fresh look-up, and writes nothing more.
    expect((await failure(archivePage(manager, '/shelved'))).status).toBe(404);
  });
});
