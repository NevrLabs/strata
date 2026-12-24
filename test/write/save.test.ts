import { describe, expect, it } from 'vitest';

import { listAudit } from '../../src/store/audit';
import { getPage, listPages } from '../../src/store/pages';
import { anonymousReader, type Reader } from '../../src/store/types';
import { archivePage, editorTarget, publishRevision, saveRevision, WriteError, type SaveInput, type Saved } from '../../src/store/write';
import { allRows, asCompiler, asRepo, archive } from '../archive';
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

/** A full `SaveInput` for `path`, for the tests that override one field each. */
const input = (path: string): SaveInput => ({
  path,
  title: path,
  level: 1,
  order: 0,
  description: '',
  body_md: `body of ${path}`,
  base_revision_id: null,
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

/** The page row, its revisions and the audit row count, to prove a refusal wrote nothing. */
const snapshot = async (path: string) => ({
  pages: await allRows<Record<string, unknown>>('SELECT * FROM pages WHERE path = ?', path),
  revisions: await allRows<Record<string, unknown>>(
    'SELECT * FROM revisions WHERE page_id = (SELECT id FROM pages WHERE path = ?) ORDER BY id',
    path,
  ),
  audit: await allRows<{ n: number }>('SELECT count(*) AS n FROM audit'),
});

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

  it('refuses an order that is not a small non-negative integer (R-P5B M5)', async () => {
    await seed();
    for (const order of [-1, 1.5, 2_000_000]) {
      expect((await failure(save(writer(1), { base_revision_id: await head(writer(1)), order }))).status).toBe(400);
    }
  });

  it('refuses a level above the install top, even for a classifier at the top (R-P5A M3)', async () => {
    await seed();
    const top: Reader = { kind: 'user', sub: 'classifier', clearance: 99, perms: ['page:write', 'page:classify'] };
    const error = await failure(save(top, { base_revision_id: await head(top), level: 5 }));

    expect(error.status).toBe(400);
    expect((await editorTarget(top, '/public'))?.level).toBe(1);
  });

  it('refuses a level above the writer’s clearance (§6)', async () => {
    await seed();
    const error = await failure(save(writer(2), { base_revision_id: await head(writer(2)), level: 3 }));

    expect(error.status).toBe(403);
    // Nothing was written: the head is still the level it was.
    expect((await editorTarget(writer(2), '/public'))?.level).toBe(1);
  });

  it('refuses a level drop without page:classify, even after a passing re-check (§6, F14)', async () => {
    await seed();
    // /internal sits at level 2, so 2 → 1 is a drop; the re-check returns the
    // same writer, who cannot classify.
    const error = await failure(
      saveRevision(
        writer(2),
        {
          path: '/internal',
          title: 'Internal',
          level: 1,
          order: 2,
          description: '',
          body_md: 'lowered',
          base_revision_id: await head(writer(2), '/internal'),
        },
        { recheck: async () => writer(2) },
      ),
    );
    expect(error.status).toBe(403);
    expect((await editorTarget(writer(2), '/internal'))?.level).toBe(2);
  });

  it('refuses a drop when the re-check lowers clearance (§6, F14)', async () => {
    await seed();
    const revoked: Reader = { kind: 'user', sub: 'classifier', clearance: 1, perms: ['page:write', 'page:classify'] };
    const error = await failure(
      saveRevision(
        classifier(4),
        {
          path: '/internal',
          title: 'Internal',
          level: 1,
          order: 2,
          description: '',
          body_md: 'lowered',
          base_revision_id: await head(classifier(4), '/internal'),
        },
        { recheck: async () => revoked },
      ),
    );
    expect(error.status).toBe(403);
    expect((await editorTarget(operator(), '/internal'))?.level).toBe(2);
  });

  it('drops a level with page:classify and a clean re-check, and audits it', async () => {
    await seed();
    const fresh: Reader = { kind: 'user', sub: 'classifier', clearance: 4, perms: ['page:write', 'page:classify'] };
    const saved = await saveRevision(
      classifier(4),
      {
        path: '/internal',
        title: 'Internal',
        level: 1,
        order: 2,
        description: '',
        body_md: 'now public',
        base_revision_id: await head(classifier(4), '/internal'),
      },
      { recheck: async () => fresh },
    );

    expect((await editorTarget(operator(), '/internal'))?.level).toBe(1);
    const marked = (await listAudit(operator(), 500)).filter(
      (row) => row.action === 'classify' && row.revision_id === saved.revision_id,
    );
    expect(marked).toHaveLength(1);
    expect(marked[0]).toMatchObject({ from_level: 2, to_level: 1 });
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
    const marked = rows.filter((row) => row.action === 'classify' && row.revision_id === saved.revision_id);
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

  it('R3-1: refuses a save on a compiler page with 409, leaving the row, head revision and audit untouched', async () => {
    await seed();
    const page = await freshPage('/compiled-save');
    await asCompiler('/compiled-save');
    const before = await snapshot('/compiled-save');

    const error = await saveRevision(classifier(4), {
      ...input('/compiled-save'),
      base_revision_id: page.revision_id,
      level: 3,
      body_md: 'WEB EDIT',
    }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(WriteError);
    expect((error as WriteError).status).toBe(409);
    expect((error as WriteError).message).toMatch(/compiler/i);
    expect((error as WriteError).message).toMatch(/read-only/i);
    expect(await snapshot('/compiled-save')).toEqual(before);
  });

  it('R3-1: refuses a publish on a compiler page with 409, leaving the row, head revision and audit untouched', async () => {
    await seed();
    const page = await freshPage('/compiled-publish');
    await asCompiler('/compiled-publish');
    const before = await snapshot('/compiled-publish');

    const error = await publishRevision(writer(1), {
      path: '/compiled-publish',
      revision_id: page.revision_id,
      base_published_revision_id: null,
    }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(WriteError);
    expect((error as WriteError).status).toBe(409);
    expect((error as WriteError).message).toMatch(/compiler/i);
    expect((error as WriteError).message).toMatch(/read-only/i);
    expect(await snapshot('/compiled-publish')).toEqual(before);
  });

  it('R3-1: refuses an archive on a compiler page with 409, leaving the row, head revision and audit untouched', async () => {
    await seed();
    await freshPage('/compiled-archive');
    await asCompiler('/compiled-archive');
    const before = await snapshot('/compiled-archive');

    const error = await archivePage(operator(), '/compiled-archive').catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(WriteError);
    expect((error as WriteError).status).toBe(409);
    expect((error as WriteError).message).toMatch(/compiler/i);
    expect((error as WriteError).message).toMatch(/read-only/i);
    expect(await snapshot('/compiled-archive')).toEqual(before);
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

  it('archives with space:manage alone, and refuses a git-synced page (§6, F11)', async () => {
    await seed();
    await freshPage('/manage-only');
    const manager: Reader = { kind: 'user', sub: 'manager', clearance: 4, perms: ['space:manage'] };
    await archivePage(manager, '/manage-only');
    expect(await editorTarget(writer(1), '/manage-only')).toBeNull();

    await freshPage('/repo-archive');
    await asRepo('/repo-archive');
    const error = await failure(archivePage(operator(), '/repo-archive'));
    expect(error.status).toBe(409);
    expect(error.message).toMatch(/read-only/);
  });

  it('refuses an agent reader on every write path (§5, F1)', async () => {
    await seed();
    const page = await freshPage('/agent-guard');
    const agent: Reader = {
      kind: 'agent',
      sub: 'agent',
      clearance: 4,
      perms: ['page:write', 'page:classify', 'space:manage'],
    };
    const base = page.revision_id;
    const before = (await listAudit(operator(), 500)).length;

    expect((await failure(saveRevision(agent, { ...input('/agent-guard'), base_revision_id: base }))).status).toBe(403);
    expect(
      (await failure(publishRevision(agent, { path: '/agent-guard', revision_id: base, base_published_revision_id: null })))
        .status,
    ).toBe(403);
    expect((await failure(archivePage(agent, '/agent-guard'))).status).toBe(403);

    // Zero rows written: no revision, no audit row, the head is untouched.
    expect((await listAudit(operator(), 500)).length).toBe(before);
    expect(await head(writer(1), '/agent-guard')).toBe(base);
  });

  it('refuses a base that is not the head it checked, before the batch (§6, F2)', async () => {
    await seed();
    const page = await freshPage('/base-check');
    await saveRevision(writer(1), { ...input('/base-check'), base_revision_id: page.revision_id, body_md: 'first' });

    // `null` is a new page's base, but this page has a head: a mismatch, not a create.
    const error = await failure(saveRevision(writer(1), { ...input('/base-check'), base_revision_id: null }));
    expect(error.status).toBe(409);
    expect(error.head?.body_md).toBe('first');
  });

  it('answers 404 and writes no page for a base against a missing path (pre-check; the SQL guard is defence in depth, F7)', async () => {
    await seed();
    expect(
      (await failure(saveRevision(writer(1), { ...input('/no-page'), base_revision_id: 1 }))).status,
    ).toBe(404);
    expect(await editorTarget(writer(1), '/no-page')).toBeNull();
  });

  it('defaults a new page to min(top, clearance), ignoring a non-classifier’s level (§6, F12)', async () => {
    await seed();
    const fields = { title: 'Defaulted', order: 0, description: '', body_md: 'body', base_revision_id: null };

    await saveRevision(writer(2), { ...fields, path: '/defaulted', level: 3 });
    expect((await editorTarget(writer(2), '/defaulted'))?.level).toBe(2);

    await saveRevision(writer(2), { ...fields, path: '/no-level', level: null });
    expect((await editorTarget(writer(2), '/no-level'))?.level).toBe(2);

    // A classifier picks its level on create.
    await saveRevision(classifier(4), { ...fields, path: '/chosen', level: 3 });
    expect((await editorTarget(classifier(4), '/chosen'))?.level).toBe(3);
  });

  it('carries order on the revision and moves the sidebar on publish (F13, N4)', async () => {
    await seed();
    const page = await freshPage('/ordered');
    await publishRevision(writer(1), { path: '/ordered', revision_id: page.revision_id, base_published_revision_id: null });
    expect((await getPage(anonymousReader, '/ordered'))?.order).toBe(0);

    // Order and body change together, then Save: the editor reloads with the new order...
    const saved = await saveRevision(writer(1), {
      ...input('/ordered'),
      base_revision_id: page.revision_id,
      order: 9,
      body_md: 'draft',
    });
    expect((await editorTarget(writer(1), '/ordered'))?.order).toBe(9);
    // ...and the live sidebar has not moved yet.
    expect((await getPage(anonymousReader, '/ordered'))?.order).toBe(0);

    // Publish sends no order of its own: the published revision's is copied.
    await publishRevision(writer(1), {
      path: '/ordered',
      revision_id: saved.revision_id,
      base_published_revision_id: page.revision_id,
    });
    expect((await getPage(anonymousReader, '/ordered'))?.order).toBe(9);
    expect((await listPages(anonymousReader)).find((entry) => entry.path === '/ordered')?.order).toBe(9);

    // A revision with no order keeps the page's current one.
    const second = await saveRevision(writer(1), {
      ...input('/ordered'),
      base_revision_id: saved.revision_id,
      order: null,
      body_md: 'second',
    });
    expect((await editorTarget(writer(1), '/ordered'))?.order).toBe(9);
    await publishRevision(writer(1), {
      path: '/ordered',
      revision_id: second.revision_id,
      base_published_revision_id: saved.revision_id,
    });
    expect((await getPage(anonymousReader, '/ordered'))?.order).toBe(9);
  });

  it('bounds the description at 1000 characters (F14)', async () => {
    await seed();
    const page = await freshPage('/described');
    expect(
      (await failure(saveRevision(writer(1), { ...input('/described'), base_revision_id: page.revision_id, description: 'x'.repeat(1001) })))
        .status,
    ).toBe(400);
    const saved = await saveRevision(writer(1), {
      ...input('/described'),
      base_revision_id: page.revision_id,
      description: 'x'.repeat(1000),
    });
    expect((await editorTarget(writer(1), '/described'))?.head_revision_id).toBe(saved.revision_id);
  });

  it('keeps a published page visible while its head is above the writer (F5)', async () => {
    await seed();
    const page = await freshPage('/blind');
    await publishRevision(writer(1), { path: '/blind', revision_id: page.revision_id, base_published_revision_id: null });
    await saveRevision(classifier(4), { ...input('/blind'), level: 2, base_revision_id: page.revision_id });

    // The writer sees the published revision but not the head.
    expect(await editorTarget(writer(1), '/blind')).toBeNull();
    expect(await getPage(writer(1), '/blind')).not.toBeNull();
  });
});
