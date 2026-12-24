import { describe, expect, it } from 'vitest';

import { TOP_LEVEL } from '../../src/levels';
import { MAX_FETCHES } from '../../src/sync/github';
import { reconcileSource } from '../../src/sync/reconcile';
import { listAudit } from '../../src/store/audit';
import { importPages } from '../../src/store/import';
import { getPage } from '../../src/store/pages';
import { applyProjects } from '../../src/store/projects';
import { getRevision, listRevisions } from '../../src/store/revisions';
import { listRepoPages, systemReader, upsertRepoPage, type RepoPage } from '../../src/store/sync';
import { operator, readerAt } from '../store/fixtures';
import { readSyncSource, seedSyncSource } from './db';
import { doc, githubMock, type MockFile } from './github';
import { cfg } from './key';

const reconcile = async (id: number, mock: ReturnType<typeof githubMock>) =>
  reconcileSource((await readSyncSource(id))!, cfg, mock.fetch);

/** Everything one run can spend: the token, the ref and the tree leave 42 blobs. */
const RUN_BLOBS = MAX_FETCHES - 3;

type AuditLine = Awaited<ReturnType<typeof listAudit>>[number];

const detail = (row: AuditLine): Record<string, string> => JSON.parse(row.detail_json ?? '{}') as Record<string, string>;

const auditOf = async (repo: string, action: string): Promise<AuditLine[]> =>
  (await listAudit(operator(), 500)).filter((row) => row.action === action && detail(row).repo === repo);

const count = async (repo: string, action: string): Promise<number> => (await auditOf(repo, action)).length;

const status = (pages: RepoPage[], originPath: string): string =>
  pages.find((page) => page.origin_path === originPath)?.status ?? 'missing';

const treeOf = (dir: string, name: string, length: number): MockFile[] =>
  Array.from({ length }, (_, index) => doc(`${dir}/${name}-${String(index).padStart(3, '0')}.md`, 1));

describe('git sync in (P4)', () => {
  it('converges a capped run, and a cursor only resumes its own window (F10, F14)', async () => {
    const repo = 't/converge';
    const files = treeOf('docs', 'doc', 120);
    const mock = githubMock(repo, files);
    const id = await seedSyncSource({ repo, path_prefix: 'docs/' });

    await reconcile(id, mock);
    const first = (await readSyncSource(id))!;
    expect(first.cursor).toBe('head-sha:docs/doc-041.md');
    expect(first.last_applied_sha).toBeNull();
    expect((await listRepoPages(id)).length).toBe(RUN_BLOBS);
    expect(mock.counts.blob).toBe(RUN_BLOBS);

    // A change at a path before the cursor belongs to the finished window: it
    // waits for the pass that reaches it instead of reopening the scan (F14).
    mock.setFiles(files.map((file) => (file.path === 'docs/doc-000.md' ? doc('docs/doc-000.md', 1, 'changed') : file)));
    await reconcile(id, mock);
    expect((await getPage(systemReader, '/doc-000'))!.body_md).toContain('body of docs/doc-000.md');
    expect((await listRepoPages(id)).length).toBe(2 * RUN_BLOBS);

    await reconcile(id, mock);
    expect((await listRepoPages(id)).length).toBe(120);
    const done = (await readSyncSource(id))!;
    expect(done.cursor).toBeNull();
    expect(done.last_applied_sha).toBe('head-sha');

    // Same head, no cursor: not one request beyond the head read.
    const seen = { tree: mock.counts.tree, blob: mock.counts.blob };
    await reconcile(id, mock);
    expect({ tree: mock.counts.tree, blob: mock.counts.blob }).toEqual(seen);

    // A new head is a new run, and picks the earlier change up.
    mock.setHeadSha('head-2');
    await reconcile(id, mock);
    expect((await getPage(systemReader, '/doc-000'))!.body_md).toContain('changed');
  });

  it('archives 120 departed files over several ticks, one audit row each (R2-P4 N4)', async () => {
    const repo = 't/mass-archive';
    const files = treeOf('docs', 'gone', 120);
    const bad = doc('docs/bad\\name.md', 1);
    const mock = githubMock(repo, [...files, bad]);
    const id = await seedSyncSource({ repo, path_prefix: 'docs/' });

    // Import everything (the bad name is refused once, for this head).
    for (let tick = 0; tick < 4 && (await readSyncSource(id))!.last_applied_sha === null; tick += 1) {
      await reconcile(id, mock);
    }
    expect((await listRepoPages(id)).length).toBe(120);
    expect((await auditOf(repo, 'sync_error')).map((row) => detail(row).reason)).toEqual(['non-canonical path']);

    // Everything leaves the tree: no more than one cap of work per tick. The first
    // tick's cap is shared with the head's one tree error audit (1 + 49 archives).
    mock.setFiles([bad]);
    mock.setHeadSha('head-2');
    const archived = async (): Promise<number> =>
      (await listRepoPages(id)).filter((page) => page.status === 'archived').length;

    await reconcile(id, mock);
    expect(await archived()).toBe(49);
    expect((await readSyncSource(id))!.cursor).toBe('head-2:');
    expect((await readSyncSource(id))!.last_applied_sha).toBe('head-sha');

    await reconcile(id, mock);
    expect(await archived()).toBe(99);
    await reconcile(id, mock);
    expect(await archived()).toBe(120);
    expect((await readSyncSource(id))!.cursor).toBeNull();
    expect((await readSyncSource(id))!.last_applied_sha).toBe('head-2');

    // Each page was archived and audited exactly once, and the bad name was
    // audited once for head-2 rather than once per resumed tick.
    const rows = await auditOf(repo, 'sync_archive');
    expect(rows.length).toBe(120);
    expect(new Set(rows.map((row) => row.page_id)).size).toBe(120);
    expect((await auditOf(repo, 'sync_error')).length).toBe(2);
  });

  it('ignores a cursor that was taken under another head (F11)', async () => {
    const repo = 't/head-move';
    const files = treeOf('notes', 'note', 120);
    const mock = githubMock(repo, files);
    const id = await seedSyncSource({ repo, path_prefix: 'notes/' });

    await reconcile(id, mock);
    expect((await readSyncSource(id))!.cursor).toMatch(/^head-sha:notes\//);

    mock.setFiles(
      files.map((file) => (file.path === 'notes/note-000.md' ? doc('notes/note-000.md', 1, 'rewritten') : file)),
    );
    mock.setHeadSha('head-2');
    await reconcile(id, mock);

    expect((await getPage(systemReader, '/note-000'))!.body_md).toContain('rewritten');
  });

  it('archives a repo page whose file left the tree, and republishes it when it returns (F4)', async () => {
    const repo = 't/delete';
    const mock = githubMock(repo, [doc('docs/a.md', 1), doc('docs/b.md', 1)]);
    const id = await seedSyncSource({ repo, path_prefix: 'docs/' });

    await reconcile(id, mock);
    expect((await listRepoPages(id)).every((page) => page.status === 'published')).toBe(true);

    mock.setFiles([doc('docs/a.md', 1)]);
    mock.setHeadSha('head-2');
    await reconcile(id, mock);
    let pages = await listRepoPages(id);
    expect(status(pages, 'docs/a.md')).toBe('published');
    expect(status(pages, 'docs/b.md')).toBe('archived');

    // The same blob SHA comes back (a revert or a force-push): it is republished.
    mock.setFiles([doc('docs/a.md', 1), doc('docs/b.md', 1)]);
    mock.setHeadSha('head-3');
    await reconcile(id, mock);
    pages = await listRepoPages(id);
    expect(status(pages, 'docs/b.md')).toBe('published');
    const restored = pages.find((page) => page.origin_path === 'docs/b.md')!;
    expect((await listRevisions(systemReader, restored.id)).length).toBe(2);
  });

  it('never overwrites a web page at the same path (K14)', async () => {
    const repo = 't/web';
    await importPages(operator(), [{ path: '/guide', title: 'Web Guide', level: 1, body_md: 'WEB CONTENT' }]);
    const mock = githubMock(repo, [doc('docs/guide.md', 1, 'Repo Guide')]);
    const id = await seedSyncSource({ repo, path_prefix: 'docs/' });

    await reconcile(id, mock);

    expect((await getPage(operator(), '/guide'))!.body_md).toBe('WEB CONTENT');
    expect(await count(repo, 'sync_conflict')).toBe(1);
    expect(mock.counts.blob).toBe(0);
  });

  it('refuses a page a web edit creates mid-run, after the tree was read (F2)', async () => {
    const repo = 't/race';
    const mock = githubMock(repo, [doc('docs/late.md', 1, 'Repo Late')]);
    const id = await seedSyncSource({ repo, path_prefix: 'docs/' });
    // The pre-check has already run when the blob is fetched, so the edit lands
    // between the ownership check and the write.
    mock.onBlob = async () => {
      await importPages(operator(), [{ path: '/late', title: 'Web Late', level: 1, body_md: 'WEB LATE' }]);
    };

    await reconcile(id, mock);

    expect((await getPage(operator(), '/late'))!.body_md).toBe('WEB LATE');
    expect(await count(repo, 'sync_conflict')).toBe(1);
    expect((await listRepoPages(id)).length).toBe(0);
  });

  it('owns pages per source: a second source cannot take one over (F3)', async () => {
    const repo = 't/owner';
    const mock = githubMock(repo, [doc('owner.md', 1)]);
    const main = await seedSyncSource({ repo });
    const release = await seedSyncSource({ repo, branch: 'release' });

    await reconcile(main, mock);
    expect(mock.counts.blob).toBe(1);
    mock.setBranch('release');
    await reconcile(release, mock);

    // N5: the refusal is decided from the tree and the page row, so the other
    // source's file costs no blob fetch.
    expect(mock.counts.blob).toBe(1);
    expect(await count(repo, 'sync_conflict')).toBe(1);
    expect((await listRepoPages(release)).length).toBe(0);
    const [page] = await listRepoPages(main);
    expect(page.status).toBe('published');
    expect((await getPage(operator(), '/owner'))!.body_md).toContain('body of owner.md');
    expect((await listRevisions(systemReader, page.id)).length).toBe(1);
  });

  it('names its own revision in every audit row of a multi-file run (F1)', async () => {
    const repo = 't/audit-link';
    const mock = githubMock(repo, [doc('docs/link-a.md', 1), doc('docs/link-b.md', 2), doc('docs/link-c.md', 3)]);
    const id = await seedSyncSource({ repo, path_prefix: 'docs/' });

    await reconcile(id, mock);

    const imports = await auditOf(repo, 'sync_import');
    expect(imports.length).toBe(3);
    const pages = await listRepoPages(id);
    for (const row of imports) {
      const revision = await getRevision(systemReader, row.revision_id!);
      expect(revision!.page_id).toBe(row.page_id);
      const page = pages.find((entry) => entry.id === row.page_id)!;
      expect(revision!.body_md).toContain(`body of ${page.origin_path}`);
    }
  });

  it('audits a level change in its own row, only once the level moves (F12)', async () => {
    const repo = 't/level-change';
    const mock = githubMock(repo, [doc('docs/p.md', 3)]);
    const id = await seedSyncSource({ repo, path_prefix: 'docs/' });

    await reconcile(id, mock);
    expect(await count(repo, 'sync_level_change')).toBe(0);

    mock.setFiles([doc('docs/p.md', 1)]);
    mock.setHeadSha('head-2');
    await reconcile(id, mock);

    const [change] = await auditOf(repo, 'sync_level_change');
    expect(change.from_level).toBe(3);
    expect(change.to_level).toBe(1);
  });

  it('refuses a path that does not survive canonicalisation (F8)', async () => {
    const repo = 't/paths';
    const mock = githubMock(repo, [doc('docs/a\\b.md', 1), doc('docs/ok.md', 1)]);
    const id = await seedSyncSource({ repo, path_prefix: 'docs/' });

    await reconcile(id, mock);

    expect((await listRepoPages(id)).map((page) => page.path)).toEqual(['/ok']);
    expect((await auditOf(repo, 'sync_error')).map((row) => detail(row).reason)).toEqual(['non-canonical path']);
    expect(mock.counts.blob).toBe(1);
  });

  it('refuses a file whose page path ends in .md (R4)', async () => {
    const repo = 't/md-suffix';
    const mock = githubMock(repo, [doc('docs/x.md.md', 1), doc('docs/md-suffix-ok.md', 1)]);
    const id = await seedSyncSource({ repo, path_prefix: 'docs/' });

    await reconcile(id, mock);

    expect((await listRepoPages(id)).map((page) => page.path)).toEqual(['/md-suffix-ok']);
    expect((await auditOf(repo, 'sync_error')).map((row) => detail(row).reason)).toEqual(['non-canonical path']);
  });

  it('keeps a page whose reserved .md path file is still in the tree (R2-3)', async () => {
    const repo = 't/md-keep';
    const mock = githubMock(repo, [doc('docs/x.md.md', 1)]);
    const id = await seedSyncSource({ repo, path_prefix: 'docs/' });
    const source = (await readSyncSource(id))!;

    await upsertRepoPage(systemReader, {
      source,
      projectId: source.project_id,
      path: '/x.md',
      originPath: 'docs/x.md.md',
      blobSha: 'blob-old',
      title: 'X',
      level: 1,
      order: 0,
      body: 'body',
    });
    await reconcile(id, mock);

    const pages = await listRepoPages(id);
    expect(pages.map((page) => page.path)).toEqual(['/x.md']);
    expect(pages[0]?.status).toBe('published');
    expect((await auditOf(repo, 'sync_error')).map((row) => detail(row).reason)).toEqual(['non-canonical path']);
  });

  it('keeps a refusal that names a hidden page out of a limited manager’s log (R-P8 M1)', async () => {
    const repo = 't/audit-hidden';
    const id = await seedSyncSource({ repo, path_prefix: 'docs/' });
    // A web page above the manager's clearance sits where a file would land.
    await importPages(operator(), [{ path: '/audit-web', title: 'Web', level: 4, body_md: 'WEB' }]);
    const mock = githubMock(repo, [doc('docs/audit-web.md', 1), doc('docs/audit-repo.md', 4)]);
    await reconcile(id, mock);
    expect(await count(repo, 'sync_conflict')).toBe(1);
    expect((await getPage(systemReader, '/audit-repo'))!.level).toBe(4);

    // One file comes back unusable, so its refusal names a hidden page by its
    // file path. The other names a page that does not exist.
    mock.setHeadSha('head-2');
    mock.setFiles([doc('docs/audit-web.md', 1), doc('docs/audit-repo.md', 9), doc('docs/audit-bad.md', 9)]);
    await reconcile(id, mock);

    const isRefusal = (row: AuditLine) => row.action === 'sync_conflict' || row.action === 'sync_error';
    const refusals = async (reader: ReturnType<typeof operator>) =>
      (await listAudit(reader, 500))
        .filter((row) => isRefusal(row) && detail(row).repo === repo)
        // A run records a conflict on every pass, so compare what is there, not how often.
        .map((row) => `${row.action} ${detail(row).path ?? detail(row).originPath}`);
    const distinct = async (reader: ReturnType<typeof operator>) => [...new Set(await refusals(reader))].sort();
    expect(await distinct(operator(2))).toEqual(['sync_error docs/audit-bad.md']);
    expect(await distinct(operator())).toEqual([
      'sync_conflict /audit-web',
      'sync_error docs/audit-bad.md',
      'sync_error docs/audit-repo.md',
    ]);
  });

  it('refuses a percent-escaped path on the pull too, and keeps a name with a lone percent (R2-P7 N2)', async () => {
    const repo = 't/escapes';
    const mock = githubMock(repo, [doc('docs/%2e%2e/x.md', 1), doc('docs/caf%C3%A9.md', 1), doc('docs/100%.md', 1)]);
    const id = await seedSyncSource({ repo, path_prefix: 'docs/' });

    await reconcile(id, mock);

    expect((await listRepoPages(id)).map((page) => page.path)).toEqual(['/100%']);
    expect((await auditOf(repo, 'sync_error')).map((row) => detail(row).reason)).toEqual([
      'non-canonical path',
      'non-canonical path',
    ]);
    expect(mock.counts.blob).toBe(1);
  });

  it('keeps a page whose file is renamed onto the same page path (R2-P4 N1)', async () => {
    const repo = 't/rename';
    const file = doc('docs/renamed.md', 1, 'Renamed');
    const mock = githubMock(repo, [file]);
    const id = await seedSyncSource({ repo, path_prefix: 'docs/' });
    await reconcile(id, mock);

    // `git mv docs/renamed.md docs/renamed/index.md`: same content, same page path.
    mock.setFiles([{ ...file, path: 'docs/renamed/index.md' }]);
    mock.setHeadSha('head-2');
    await reconcile(id, mock);
    const pages = await listRepoPages(id);
    expect(pages.map((page) => [page.path, page.origin_path, page.status])).toEqual([
      ['/renamed', 'docs/renamed/index.md', 'published'],
    ]);
    expect(await count(repo, 'sync_archive')).toBe(0);

    // The same head again takes the early return and must leave it published.
    await reconcile(id, mock);
    expect(status(await listRepoPages(id), 'docs/renamed/index.md')).toBe('published');
  });

  it('keeps x/index.md over x.md and stops the flip-flop (F9)', async () => {
    const repo = 't/dupe';
    const mock = githubMock(repo, [doc('docs/handbook.md', 1, 'Flat'), doc('docs/handbook/index.md', 1, 'Index')]);
    const id = await seedSyncSource({ repo, path_prefix: 'docs/' });

    await reconcile(id, mock);

    const pages = await listRepoPages(id);
    expect(pages.map((page) => page.path)).toEqual(['/handbook']);
    expect((await getPage(systemReader, '/handbook'))!.body_md).toContain('# Index');
    expect((await auditOf(repo, 'sync_error')).map((row) => detail(row).originPath)).toEqual(['docs/handbook.md']);

    mock.setHeadSha('head-2');
    await reconcile(id, mock);
    expect((await listRevisions(systemReader, pages[0].id)).length).toBe(1);
  });

  it('skips a blob the tree says is over 1 MB, before fetching it (F7)', async () => {
    const repo = 't/size';
    const mock = githubMock(repo, [{ ...doc('docs/huge.md', 1), size: 2 * 1048576 }]);
    const id = await seedSyncSource({ repo, path_prefix: 'docs/' });

    await reconcile(id, mock);

    expect(await getPage(systemReader, '/huge')).toBeNull();
    expect(mock.counts.blob).toBe(0);
    expect((await auditOf(repo, 'sync_error')).map((row) => detail(row).reason)).toEqual(['blob over 1 MB']);
  });

  it('walks only the prefix when the recursive tree is truncated (F7)', async () => {
    const repo = 't/truncated';
    const mock = githubMock(repo, [doc('docs/ta.md', 1), doc('docs/deep/tc.md', 1), doc('other/tb.md', 1)]);
    mock.setTruncated(true);
    const id = await seedSyncSource({ repo, path_prefix: 'docs/' });

    await reconcile(id, mock);

    expect((await listRepoPages(id)).map((page) => page.path)).toEqual(['/deep/tc', '/ta']);
    // The recursive attempt, then the root, `docs` and `docs/deep`: `other` is never read.
    expect(mock.counts.tree).toBe(4);
  });

  it('sends the user agent and API version on every GitHub call (F6)', async () => {
    const repo = 't/headers';
    const mock = githubMock(repo, [doc('docs/ha.md', 1)]);
    const id = await seedSyncSource({ repo, path_prefix: 'docs/' });

    await reconcile(id, mock);

    expect(mock.requests.length).toBeGreaterThan(0);
    for (const request of mock.requests) {
      expect(request.userAgent).toBe('strata-wiki-sync');
      expect(request.apiVersion).toBe('2022-11-28');
    }
  });

  it('applies frontmatter levels', async () => {
    const repo = 't/levels';
    const mock = githubMock(repo, [doc('docs/low.md', 1), doc('docs/high.md', 3)]);
    const id = await seedSyncSource({ repo, path_prefix: 'docs/' });

    await reconcile(id, mock);

    expect((await getPage(readerAt(1), '/low'))?.level).toBe(1);
    expect((await getPage(readerAt(3), '/high'))?.level).toBe(3);
    expect(await getPage(readerAt(2), '/high')).toBeNull();
  });

  it('falls back to the top level when frontmatter level is missing', async () => {
    const repo = 't/missing';
    const file: MockFile = { path: 'docs/noLevel.md', content: '---\ntitle: Secret\n---\n# Secret\n\nno level here\n' };
    const mock = githubMock(repo, [file]);
    const id = await seedSyncSource({ repo, path_prefix: 'docs/' });

    await reconcile(id, mock);

    expect((await getPage(systemReader, '/noLevel'))?.level).toBe(TOP_LEVEL);
    expect(await getPage(readerAt(TOP_LEVEL - 1), '/noLevel')).toBeNull();
  });

  it('refuses an invalid level without writing a page', async () => {
    const repo = 't/bad-level';
    const mock = githubMock(repo, [{ path: 'docs/bad.md', content: '---\ntitle: Bad\nlevel: 9\n---\nbody\n' }]);
    const id = await seedSyncSource({ repo, path_prefix: 'docs/' });

    await reconcile(id, mock);

    expect(await getPage(systemReader, '/bad')).toBeNull();
    expect((await auditOf(repo, 'sync_error')).map((row) => detail(row).reason)).toEqual(['invalid level']);
  });

  it('rejects a body over 1 MB by the size the tree reports, before fetching it (F7)', async () => {
    const repo = 't/big';
    const big: MockFile = {
      path: 'docs/big.md',
      content: `---\ntitle: Big\nlevel: 1\n---\n${'x'.repeat(1_048_577)}`,
    };
    const mock = githubMock(repo, [big]);
    const id = await seedSyncSource({ repo, path_prefix: 'docs/' });

    await reconcile(id, mock);

    expect(await getPage(systemReader, '/big')).toBeNull();
    expect(mock.counts.blob).toBe(0);
    expect((await auditOf(repo, 'sync_error')).map((row) => detail(row).reason)).toEqual(['blob over 1 MB']);
  });

  it('L10: a pull source is a root project and refuses a tree path that names another project', async () => {
    const repo = 't/pull-namespace';
    await applyProjects(operator(), [{ slug: 'root' }, { slug: 'docs' }]);
    const id = await seedSyncSource({ repo, path_prefix: '' });
    const mock = githubMock(repo, [doc('docs/x.md', 1, 'Docs X'), doc('y.md', 1, 'Root Y')]);

    await reconcile(id, mock);

    expect(await getPage(operator(), '/y')).not.toBeNull();
    expect(await getPage(operator(), '/docs/x')).toBeNull();
    expect(await count(repo, 'sync_conflict')).toBe(1);
    expect((await listRepoPages(id)).map((page) => page.path)).toEqual(['/y']);
  });
});
