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

/** The head revision a writer would see in the editor. */
const head = async (reader: Reader, path = '/public') => {
  const target = await editorTarget(reader, path);
  return { target, base: target?.head_revision_id ?? null };
};

describe('save (§6, K9)', () => {
  it('creates a page on a first save, and the head is the new draft', async () => {
    await seed();
    const saved = await saveRevision(writer(2), {
      path: '/fresh',
      title: 'Fresh',
      level: 1,
      order: 7,
      description: 'new',
      body_md: '# Fresh',
      base_revision_id: null,
    });

    expect(saved.created).toBe(true);
    const target = await editorTarget(writer(2), '/fresh');
    expect(target?.head_revision_id).toBe(saved.revision_id);
    expect(target?.body_md).toBe('# Fresh');
    expect(target?.level).toBe(1);
    // A draft is invisible to readers without page:write (§2).
    expect(await getPage(anonymousReader, '/fresh')).toBeNull();
  });

  it('advances the head of a draft and leaves the published copy alone', async () => {
    await seed();
    const published = await getPage(anonymousReader, '/public');
    const { base } = await head(writer(1));

    const saved = await saveRevision(writer(1), {
      path: '/public',
      title: 'Public, edited',
      level: 1,
      order: 1,
      description: '',
      body_md: 'new draft body',
      base_revision_id: base,
    });

    expect(saved.revision_id).not.toBe(published!.revision_id);
    expect(await getPage(anonymousReader, '/public')).toMatchObject({
      revision_id: published!.revision_id,
      body_md: 'A public page.',
      title: 'Public',
    });
  });

  it('answers a stale base with 409 and the current head (K9)', async () => {
    await seed();
    const { base } = await head(writer(1));
    // Someone else saves first.
    await save(writer(1), { base_revision_id: base, body_md: 'first' });

    const error = await failure(save(writer(1), { base_revision_id: base, body_md: 'second' }));
    expect(error.status).toBe(409);
    expect(error.head?.body_md).toBe('first');
  });

  it('gives exactly one 200 and one 409 for two concurrent saves at one base (K9)', async () => {
    await seed();
    const { base } = await head(writer(1));

    const results = await Promise.allSettled([
      save(writer(1), { base_revision_id: base, body_md: 'a' }),
      save(writer(1), { base_revision_id: base, body_md: 'b' }),
    ]);

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.filter((result) => result.status === 'rejected');
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(WriteError);
    expect((rejected[0] as PromiseRejectedResult).reason.status).toBe(409);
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
    const { base } = await head(writer(2));
    const error = await failure(save(writer(2), { base_revision_id: base, level: 3 }));

    expect(error.status).toBe(403);
    expect(await editorTarget(writer(2), '/public')).toMatchObject({ level: 1, body_md: 'A public page.' });
  });

  it('refuses a level change without page:classify (§6)', async () => {
    await seed();
    const { base } = await head(writer(2));
    // Raising 1 → 2 is within a clearance-2 writer’s reach, but not its perms.
    const error = await failure(save(writer(2), { base_revision_id: base, level: 2 }));
    expect(error.status).toBe(403);
  });

  it('audits the level change with both levels, in the same write', async () => {
    await seed();
    const { base } = await head(classifier(4));
    const saved = await saveRevision(classifier(4), {
      path: '/public',
      title: 'Public',
      level: 2,
      order: 1,
      description: '',
      body_md: 'A public page.',
      base_revision_id: base,
    });

    expect((await editorTarget(classifier(4), '/public'))?.level).toBe(2);

    const rows = await listAudit(operator());
    const marked = rows.filter((row) => row.action === 'classify');
    expect(marked).toHaveLength(1);
    expect(marked[0]).toMatchObject({ page_id: saved.page_id, from_level: 1, to_level: 2 });
  });

  it('audits a plain save as well (K12)', async () => {
    await seed();
    const { base } = await head(writer(1));
    const saved = await save(writer(1), { base_revision_id: base });

    const rows = await listAudit(operator());
    const marked = rows.filter((row) => row.action === 'save');
    expect(marked).toHaveLength(1);
    expect(marked[0]).toMatchObject({ revision_id: saved.revision_id, from_level: 1, to_level: 1 });
  });

  it('writes no audit row for a refused save (K12)', async () => {
    await seed();
    const { base } = await head(writer(2));
    await failure(save(writer(2), { base_revision_id: base, level: 3 }));

    const rows = await listAudit(operator());
    expect(rows.filter((row) => row.action === 'save' || row.action === 'classify')).toHaveLength(0);
  });

  it('is read-only for a page synced from git (§6)', async () => {
    await seed();
    await asRepo('/public');
    const { base } = await head(writer(1));

    const error = await failure(save(writer(1), { base_revision_id: base }));
    expect(error.status).toBe(409);
    expect(error.message).toMatch(/read-only/);
  });

  it('treats an archived page as a miss (K2)', async () => {
    await seed();
    const { base } = await head(writer(1));
    await archive('/public');

    expect(await editorTarget(writer(1), '/public')).toBeNull();
    expect((await failure(save(writer(1), { base_revision_id: base }))).status).toBe(404);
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
    const manager: Reader = { kind: 'user', sub: 'manager', clearance: 4, perms: ['page:write', 'space:manage'] };

    await archivePage(manager, '/public');
    expect(await getPage(anonymousReader, '/public')).toBeNull();

    const rows = await listAudit(operator());
    expect(rows.filter((row) => row.action === 'archive')).toHaveLength(1);
    // Archiving again is a conflict, and nothing is audited twice.
    expect((await failure(archivePage(manager, '/public'))).status).toBe(404);
  });
});
