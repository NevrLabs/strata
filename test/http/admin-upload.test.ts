/**
 * N3 — `POST /_strata/admin/upload` (design v0.8 §6.4; K2, K8, K12, K14, K18's upload twin, L10):
 * a plain `.md` upload through the import path — an editor session with `page:write`,
 * same-origin, all-or-nothing, one `source_upload` row in the same batch.
 */
import { describe, expect, it } from 'vitest';

import { POST } from '../../src/plugin/routes/admin-upload';
import { listAudit } from '../../src/store/audit';
import { importPages } from '../../src/store/import';
import { getPage } from '../../src/store/pages';
import { applyProjects, listProjects } from '../../src/store/projects';
import { getRevision } from '../../src/store/revisions';
import { anonymousReader, type Reader } from '../../src/store/types';
import { archivePage, editorTarget, saveRevision } from '../../src/store/write';
import { beforeNextBatch, exec, failAuditInserts, firstRow } from '../archive';
import { operator, readerAt, writer } from '../store/fixtures';
import { rejection } from '../sync/fake-registry';
import { fakeContext } from './context';

const ORIGIN = { origin: 'https://strata.test' };
const UPLOAD = 'https://strata.test/_strata/admin/upload';

const file = (name: string, content: string): File => new File([content], name, { type: 'text/markdown' });
const doc = (title: string, level?: number): string =>
  `---\ntitle: ${title}\n${level === undefined ? '' : `level: ${level}\n`}---\nbody of ${title}\n`;

const upload = async (
  files: File[],
  options: { project?: string; reader?: Reader; headers?: Record<string, string>; recheck?: () => Promise<Reader> } = {},
): Promise<Response> => {
  const form = new FormData();
  if (options.project !== undefined) form.append('project', options.project);
  for (const entry of files) form.append('files', entry);
  const { context } = fakeContext({
    reader: options.reader ?? writer(2),
    method: 'POST',
    url: UPLOAD,
    form,
    headers: options.headers ?? ORIGIN,
  });
  if (options.recheck) context.locals.refreshNow = options.recheck;
  return POST(context);
};

const rowsOf = async (action: string) => (await listAudit(operator(), 50)).filter((row) => row.action === action);

describe('N3 — POST /_strata/admin/upload (§6.4)', () => {
  it('K8: a POST from another origin, or without an Origin, is 403 and writes nothing', async () => {
    expect((await upload([file('guide/a.md', doc('A', 1))], { headers: { origin: 'https://evil.test' } })).status).toBe(403);
    expect((await upload([file('guide/a.md', doc('A', 1))], { headers: {} })).status).toBe(403);
    expect(await getPage(operator(), '/guide/a')).toBeNull();
  });

  it('K2: without page:write the route is the one JSON 404, byte for byte as a missing object', async () => {
    for (const reader of [anonymousReader, readerAt(2)]) {
      const response = await upload([file('guide/a.md', doc('A', 1))], { reader });
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: 'not found' });
    }
    expect(await getPage(operator(), '/guide/a')).toBeNull();
  });

  it('n3-upload-imports: plain .md files become published pages, with one source_upload row in the same batch (K12)', async () => {
    // The upload's own row and the operator import's per-page rows — counted from before.
    const uploadsBefore = (await rowsOf('source_upload')).filter((row) => row.page_id === null).length;
    const importsBefore = (await rowsOf('operator_import')).length;
    const response = await upload([file('guide/a.md', doc('A', 2)), file('guide/b.md', '# No frontmatter\n\nbody\n')]);
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ imported: 2 });

    const a = (await getPage(readerAt(2), '/guide/a'))!;
    expect(a).toMatchObject({ title: 'A', level: 2, status: 'published', project_id: 1 });
    // A missing level is the editor's default for a new page: min(top, the writer's clearance).
    expect(await getPage(readerAt(2), '/guide/b')).toMatchObject({ title: 'b', level: 2, status: 'published' });
    expect(await getPage(anonymousReader, '/guide/a')).toBeNull();

    // The upload's own site-level row, and the per-page rows it writes under the session (source_upload).
    const siteRows = (await rowsOf('source_upload')).filter((row) => row.page_id === null);
    const pageRows = (await rowsOf('source_upload')).filter((row) => row.page_id !== null);
    expect(siteRows).toHaveLength(uploadsBefore + 1);
    expect(siteRows[0]).toMatchObject({ actor_sub: 'writer', page_id: null, project_id: null });
    const detail = JSON.parse(siteRows[0].detail_json ?? 'null') as { files: number; project: string | null; bytes: number };
    expect(detail).toMatchObject({ files: 2, project: null });
    expect(detail.bytes).toBeGreaterThan(0);
    expect(pageRows.map((row) => row.page_id)).toEqual(expect.arrayContaining([a.id]));
    expect(await rowsOf('operator_import')).toHaveLength(importsBefore);
  });

  it('n3-upload-k18-twin: an invalid second file, or a level the writer cannot grant, writes nothing', async () => {
    const before = (await listAudit(operator(), 50)).length;
    const invalid = await upload([file('ok/c.md', doc('C', 1)), file('bad/d.md', doc('D', 9))]);
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toEqual({ error: 'invalid level in bad/d.md' });
    expect(await getPage(operator(), '/ok/c')).toBeNull();
    expect(await getPage(operator(), '/bad/d')).toBeNull();
    expect((await listAudit(operator(), 50)).length).toBe(before);

    // A level above the writer's clearance is the editor's 403 (§6), and it writes nothing.
    const tooHigh = await upload([file('high.md', doc('High', 3))], { reader: writer(2) });
    expect(tooHigh.status).toBe(403);
    expect(await tooHigh.json()).toEqual({ error: 'level must be 1..2' });
    expect(await getPage(operator(), '/high')).toBeNull();
    expect((await listAudit(operator(), 50)).length).toBe(before);
  });

  it('refuses what is not a plain .md path, two files for one page, and the caps: at most 50 files, at most 8 MB', async () => {
    expect((await upload([file('notes.txt', 'x')])).status).toBe(400);
    expect((await upload([file('../escape.md', doc('E', 1))])).status).toBe(400);
    expect((await upload([file('%2e%2e/escape.md', doc('E', 1))])).status).toBe(400);
    const twice = await upload([file('x.md', doc('X', 1)), file('x/index.md', doc('X', 1))]);
    expect(twice.status).toBe(400);
    expect(await twice.json()).toEqual({ error: 'two files for one page: /x' });
    const fiftyOne = Array.from({ length: 51 }, (_, index) => file(`bulk/${index}.md`, doc(`P${index}`, 1)));
    expect((await upload(fiftyOne)).status).toBe(413);
    expect((await upload([file('big.md', 'x'.repeat(8 * 1024 * 1024 + 1))])).status).toBe(413);
    expect((await upload([])).status).toBe(400);
    expect(await getPage(operator(), '/x')).toBeNull();
    expect(await getPage(operator(), '/bulk/0')).toBeNull();
  });

  it('n3-k14-upload-cross-project: a file naming another project than the upload\'s is a sync_conflict — nothing written (K14, L10)', async () => {
    await applyProjects(operator(), [{ slug: 'root' }, { slug: 'x' }]);
    const response = await upload([file('x/y.md', doc('Foreign', 1))], { project: 'root' });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'project "root" does not own /x/y' });
    expect(await getPage(operator(), '/x/y')).toBeNull();
    const conflicts = await rowsOf('sync_conflict');
    expect(conflicts).toHaveLength(1);
    expect(JSON.parse(conflicts[0].detail_json ?? 'null')).toMatchObject({ path: '/x/y', named: 'root', expected: 'x' });
  });

  it('n3-k2-upload-namespace: an uploaded page of another project is invisible below its level — a miss like any miss', async () => {
    await applyProjects(operator(), [{ slug: 'root' }, { slug: 'x' }]);
    const x = (await listProjects()).find((project) => project.slug === 'x')!;
    expect((await upload([file('public.md', doc('Open', 1)), file('x/secret.md', doc('Hidden', 2))])).status).toBe(201);

    // Both landed at the writer's default (a non-classifier cannot pick a level, §6); the reader at that level sees them.
    expect(await getPage(readerAt(2), '/public')).toMatchObject({ title: 'Open', level: 2, project_id: 1 });
    // The same null as a path that was never uploaded: nothing tells the two apart (K2).
    expect(await getPage(anonymousReader, '/x/secret')).toBeNull();
    expect(await getPage(anonymousReader, '/x/missing')).toBeNull();
    expect(await getPage(readerAt(2), '/x/secret')).toMatchObject({ title: 'Hidden', project_id: x.id });
  });

  it('n3-audit-source-upload-fails-closed: a failed audit insert refuses the whole upload — no page, no revision, no row', async () => {
    const before = (await listAudit(operator(), 50)).length;
    await failAuditInserts(true);
    try {
      await rejection(upload([file('fails-closed/a.md', doc('A', 1))]));
    } finally {
      await failAuditInserts(false);
    }
    expect(await getPage(operator(), '/fails-closed/a')).toBeNull();
    expect((await listAudit(operator(), 50)).length).toBe(before);
  });
});

describe('N3 fix 1 — the upload applies the editor\'s rules to every entry (§6, K2, K9)', () => {
  it('n3-upload-hidden-404: a page above the writer\'s clearance is the editor\'s 404 — nothing overwritten', async () => {
    await importPages(operator(), [{ path: '/guide/hidden', title: 'Hidden', level: 4, body_md: 'TOP SECRET' }]);
    const before = (await getPage(operator(), '/guide/hidden'))!;

    const response = await upload([file('guide/hidden.md', '---\ntitle: Hidden\nlevel: 4\n---\nOVERWRITTEN\n')], { reader: writer(1) });

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'not found' });
    expect(await getPage(operator(), '/guide/hidden')).toMatchObject({ title: 'Hidden', level: 4, body_md: 'TOP SECRET', revision_id: before.revision_id });
  });

  it('n3-upload-no-declassify: a level-1 session cannot lower a level-4 page — refused, the page intact', async () => {
    await importPages(operator(), [{ path: '/guide/secret', title: 'Secret', level: 4, body_md: 'TOP SECRET' }]);

    const response = await upload([file('guide/secret.md', doc('Stolen', 1))], { reader: writer(1) });

    expect(response.status).toBe(404);
    expect(await getPage(operator(), '/guide/secret')).toMatchObject({ title: 'Secret', level: 4, body_md: 'TOP SECRET' });
  });

  it('n3-upload-repo-409: a git-synced page is read-only on the web, the upload included — the editor\'s 409', async () => {
    await importPages(operator(), [{ path: '/guide/synced', title: 'Synced', level: 1, body_md: 'FROM GIT' }]);
    // The one source value the web never writes: a synced page, staged as the sync leaves it.
    await exec(`UPDATE pages SET source = 'repo' WHERE path = '/guide/synced'`);

    const response = await upload([file('guide/synced.md', doc('Synced', 1))], { reader: writer(2) });

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'this page is synced from git and read-only in Strata' });
    expect(await getPage(operator(), '/guide/synced')).toMatchObject({ title: 'Synced', body_md: 'FROM GIT' });
  });

  it('n3-upload-archived-404: an archived page is a miss — the upload cannot republish it', async () => {
    await importPages(operator(), [{ path: '/guide/gone', title: 'Gone', level: 1, body_md: 'OLD' }]);
    await archivePage(operator(), '/guide/gone');

    const response = await upload([file('guide/gone.md', doc('Back', 1))], { reader: writer(2) });

    expect(response.status).toBe(404);
    // An archived page is invisible to every reader (K13), so its row is read directly.
    expect(await firstRow('SELECT p.status, p.title, r.body_md FROM pages p JOIN revisions r ON r.id = p.head_revision_id WHERE p.path = ?', '/guide/gone')).toEqual({
      status: 'archived',
      title: 'Gone',
      body_md: 'OLD',
    });
  });

  it('n3-upload-keeps-omitted: an existing page keeps its level and order when the frontmatter omits them', async () => {
    await importPages(operator(), [{ path: '/guide/kept', title: 'Kept', level: 3, order: 7, body_md: 'old' }]);

    const response = await upload([file('guide/kept.md', '---\ntitle: Kept\n---\nnew body\n')], { reader: writer(4) });

    expect(response.status).toBe(201);
    // The parsed body keeps its trailing newline, as the pull stores it.
    expect(await getPage(operator(), '/guide/kept')).toMatchObject({ title: 'Kept', level: 3, order: 7, body_md: 'new body\n' });
  });

  it('n3-upload-new-page-default-level: a writer without page:classify cannot pick a new page\'s level — it takes the default', async () => {
    const response = await upload([file('guide/chosen.md', doc('Chosen', 1))], { reader: writer(2) });

    expect(response.status).toBe(201);
    // §6: min(top, the writer's clearance); the chosen 1 is not the writer's to grant.
    expect(await getPage(operator(), '/guide/chosen')).toMatchObject({ title: 'Chosen', level: 2 });
  });

  it('n3-upload-level-change-needs-classify: a visible page\'s level does not change without page:classify', async () => {
    await importPages(operator(), [{ path: '/guide/visible', title: 'Visible', level: 2, body_md: 'old' }]);

    const response = await upload([file('guide/visible.md', doc('Visible', 1))], { reader: writer(2) });

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: 'a level change needs page:classify' });
    expect(await getPage(operator(), '/guide/visible')).toMatchObject({ level: 2, body_md: 'old' });
  });

  it('n3-upload-author: an upload is the session\'s own write — its revision carries the session\'s sub as an editor (M7), and its page rows are source_upload', async () => {
    const author: Reader = { ...writer(2), sub: 'dewi', name: 'Dewi Kartika' };
    const importsBefore = (await rowsOf('operator_import')).length;

    expect((await upload([file('guide/mine.md', doc('Mine', 2))], { reader: author })).status).toBe(201);

    const page = (await getPage(operator(), '/guide/mine'))!;
    // §12.9 (M7): the kind is stored, never the person's name.
    expect(await getRevision(operator(), page.revision_id)).toMatchObject({ author_sub: 'dewi', author_name: 'Editor' });
    const rows = (await rowsOf('source_upload')).filter((row) => row.page_id === page.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actor_sub: 'dewi', revision_id: page.revision_id, to_level: 2 });
    expect(await rowsOf('operator_import')).toHaveLength(importsBefore);
  });

  it('n3-upload-keeps-description: a re-upload without a description keeps the stored one', async () => {
    await saveRevision(writer(2), {
      path: '/guide/described',
      title: 'Described',
      level: 1,
      order: 0,
      description: 'my description',
      body_md: 'old',
      base_revision_id: null,
    });

    const response = await upload([file('guide/described.md', '---\ntitle: Described\n---\nnew body\n')], { reader: writer(2) });

    expect(response.status).toBe(201);
    expect((await editorTarget(writer(2), '/guide/described'))?.description).toBe('my description');
  });

  it('n3-upload-keeps-title: a re-upload without a title keeps the stored one, not the file\'s name', async () => {
    await importPages(operator(), [{ path: '/guide/titled', title: 'My Title', level: 1, body_md: 'old' }]);

    const response = await upload([file('guide/titled.md', 'new body\n')], { reader: writer(2) });

    expect(response.status).toBe(201);
    expect(await getPage(operator(), '/guide/titled')).toMatchObject({ title: 'My Title', body_md: 'new body\n' });
  });

  it('n3-upload-keeps-root-title: index.md without a title keeps the root page\'s, and a new root page needs one', async () => {
    const untitled = () => upload([file('index.md', 'new home\n')], { reader: writer(2) });
    // The migration seeds `/` as "Welcome"; the file's own name is empty.
    expect((await untitled()).status).toBe(201);
    expect(await getPage(operator(), '/')).toMatchObject({ title: 'Welcome', body_md: 'new home\n' });

    await exec(`UPDATE pages SET path = '/retired-root' WHERE path = '/'`);
    try {
      const fresh = await untitled();
      expect(fresh.status).toBe(400);
      expect(await fresh.json()).toEqual({ error: 'title is required' });
      expect(await getPage(operator(), '/')).toBeNull();
    } finally {
      await exec(`UPDATE pages SET path = '/' WHERE path = '/retired-root'`);
    }
  });

  it('n3-upload-race-409: a raise to L4 between the admission read and the write answers 409 and leaves L4 intact', async () => {
    await importPages(operator(), [{ path: '/guide/race', title: 'Race', level: 1, body_md: 'original' }]);
    const restore = beforeNextBatch(async () => {
      await importPages(operator(), [{ path: '/guide/race', title: 'Raised', level: 4, body_md: 'TOP SECRET' }]);
    });
    let response: Response;
    try {
      response = await upload([file('guide/race.md', doc('Race', 1))], { reader: writer(2) });
    } finally {
      restore();
    }

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'someone else wrote /guide/race first' });
    expect(await getPage(operator(), '/guide/race')).toMatchObject({ title: 'Raised', level: 4, body_md: 'TOP SECRET' });
    // Both of the insert's guards, not the 409 alone: no revision and no row of the upload's on the L4 page.
    const page = (await getPage(operator(), '/guide/race'))!;
    expect(await firstRow('SELECT count(*) AS n FROM revisions WHERE page_id = ?', page.id)).toEqual({ n: 2 });
    expect(await firstRow(`SELECT count(*) AS n FROM audit WHERE page_id = ? AND action IN ('source_upload', 'classify')`, page.id)).toEqual({ n: 0 });
  });

  it('n3-upload-lost-race-nothing-written: a head that moves after the admission refuses the whole upload — no page, revision or audit row for the others (§6.4, K9)', async () => {
    await importPages(operator(), [
      { path: '/guide/lost-a', title: 'A', level: 1, body_md: 'a before' },
      { path: '/guide/lost-b', title: 'B', level: 1, body_md: 'b before' },
    ]);
    const a = (await getPage(operator(), '/guide/lost-a'))!;
    const revisionsOfA = () => firstRow('SELECT count(*) AS n FROM revisions WHERE page_id = ?', a.id);
    const rowsOfA = () => firstRow('SELECT count(*) AS n FROM audit WHERE page_id = ?', a.id);
    // Counted whole: `listAudit`'s window would move under the racer's own rows.
    const uploadRows = () => firstRow(`SELECT count(*) AS n FROM audit WHERE action = 'source_upload'`);
    const before = { revisions: await revisionsOfA(), audit: await rowsOfA(), uploads: await uploadRows() };
    // B's head moves between the admission read and the upload's batch.
    const restore = beforeNextBatch(async () => {
      await importPages(operator(), [{ path: '/guide/lost-b', title: 'B', level: 1, body_md: 'b raced' }]);
    });
    let response: Response;
    try {
      response = await upload(
        [file('guide/lost-a.md', doc('A', 1)), file('guide/lost-new.md', doc('New', 1)), file('guide/lost-b.md', doc('B', 1))],
        { reader: writer(2) },
      );
    } finally {
      restore();
    }

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'someone else wrote /guide/lost-b first' });
    expect(await getPage(operator(), '/guide/lost-a')).toMatchObject({ body_md: 'a before', revision_id: a.revision_id });
    expect(await revisionsOfA()).toEqual(before.revisions);
    expect(await rowsOfA()).toEqual(before.audit);
    expect(await uploadRows()).toEqual(before.uploads);
    expect(await getPage(operator(), '/guide/lost-new')).toBeNull();
    expect(await getPage(operator(), '/guide/lost-b')).toMatchObject({ body_md: 'b raced' });
  });

  it('n3-upload-recheck-before-drop: the IdP recheck is invoked before a level is lowered, and its refusal leaves the level intact', async () => {
    await importPages(operator(), [{ path: '/guide/lowered', title: 'Lowered', level: 3, body_md: 'secret' }]);
    const classifier: Reader = { kind: 'user', sub: 'classifier', clearance: 4, perms: ['page:write', 'page:classify'] };
    let calls = 0;

    const refused = await upload([file('guide/lowered.md', doc('Lowered', 2))], {
      reader: classifier,
      recheck: async () => {
        calls += 1;
        return { ...classifier, perms: ['page:write'] };
      },
    });
    expect(refused.status).toBe(403);
    expect(calls).toBe(1);
    expect(await getPage(operator(), '/guide/lowered')).toMatchObject({ level: 3, body_md: 'secret' });

    const allowed = await upload([file('guide/lowered.md', doc('Lowered', 2))], {
      reader: classifier,
      recheck: async () => {
        calls += 1;
        return classifier;
      },
    });
    expect(allowed.status).toBe(201);
    expect(calls).toBe(2);
    expect(await getPage(operator(), '/guide/lowered')).toMatchObject({ level: 2 });
  });
});
