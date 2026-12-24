/**
 * C1 — the compiler ingest (design v0.8 §8.2; K12, K18; G-batch). The batch is
 * all-or-nothing: the 51st page, a duplicate derived path, a throw mid-batch, a
 * cap overflow, an invalid level or a malformed field each leave zero rows in
 * every table (counted per table); a valid 50 pages writes one transaction of
 * four statements per page plus the in-batch `compile_import` audit rows.
 */
import { describe, expect, it } from 'vitest';

import { listAudit } from '../../src/store/audit';
import {
  CompileError,
  compileImport,
  MAX_COMPILE_PAGES,
} from '../../src/store/compiler-ingest';
import { importPages } from '../../src/store/import';
import { getPage } from '../../src/store/pages';
import { applyProjects, listProjects, siteGeneration } from '../../src/store/projects';
import { getRevision } from '../../src/store/revisions';
import { anonymousReader } from '../../src/store/types';
import { allRows, countBatches, exec, failAuditInserts } from '../archive';
import { operator } from './fixtures';

const batchOf = (pages: unknown[], project = 'root') => ({
  project,
  source_commit: 'a'.repeat(40),
  compiler_sha256: 'f'.repeat(64),
  pages,
});

const pageOf = (path: string, extra: Record<string, unknown> = {}) => ({
  path,
  title: `Title ${path}`,
  body_md: `Body of ${path}`,
  ...extra,
});

const tableCounts = async (): Promise<Record<'pages' | 'revisions' | 'attachments' | 'audit', number>> => {
  const count = async (table: string): Promise<number> =>
    (await allRows<{ n: number }>(`SELECT count(*) AS n FROM ${table}`))[0].n;
  return {
    pages: await count('pages'),
    revisions: await count('revisions'),
    attachments: await count('attachments'),
    audit: await count('audit'),
  };
};

const rejection = async (run: Promise<unknown>): Promise<Error> => {
  try {
    await run;
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
  throw new Error('expected rejection');
};

const ensureProjects = async (): Promise<void> => {
  const slugs = (await listProjects()).map((project) => project.slug);
  const rows = [{ slug: 'root' }];
  for (const slug of ['docs', 'notes']) if (!slugs.includes(slug)) rows.push({ slug });
  if (rows.length > 1) await applyProjects(operator(), rows);
};

describe('compiler ingest (C1, K18, K12)', () => {
  it('imports pages under the project prefix with their audit rows and bumps the generation', async () => {
    await ensureProjects();
    const before = await siteGeneration();
    const result = await compileImport(
      operator(),
      batchOf(
        [
          pageOf('index.md', { title: 'Docs home', body_md: 'Home', level: 1 }),
          pageOf('guide/intro.md', {
            title: 'Intro',
            body_md: 'Intro body',
            level: 2,
            order: 3,
            description: 'A short description',
          }),
          pageOf('hidden.md', { title: 'Draft', body_md: 'Draft body', draft: true }),
        ],
        'docs',
      ),
    );
    expect(result.pages).toBe(3);
    expect(result.revisions).toBe(3);
    expect(result.auditIds).toHaveLength(3);
    expect(new Set(result.auditIds).size).toBe(3);

    const docs = (await listProjects()).find((project) => project.slug === 'docs')!;
    const home = await getPage(operator(), '/docs');
    expect(home).toMatchObject({ title: 'Docs home', status: 'published', project_id: docs.id, level: 1 });
    const intro = await getPage(operator(), '/docs/guide/intro');
    expect(intro).toMatchObject({ title: 'Intro', status: 'published', level: 2, order: 3, project_id: docs.id });
    expect(await getPage(anonymousReader, '/docs/hidden')).toBeNull();
    const stored = await allRows<{ description: string }>('SELECT description FROM revisions WHERE id = ?', intro!.revision_id);
    expect(stored[0].description).toBe('A short description');
    expect(await getRevision(operator(), intro!.revision_id)).toMatchObject({ body_md: 'Intro body', level: 2 });
    expect(await siteGeneration()).toBeGreaterThan(before);

    const audits = (await listAudit(operator(), 500)).filter((row) => row.action === 'compile_import');
    for (const path of ['/docs', '/docs/guide/intro', '/docs/hidden']) {
      const row = audits.find((entry) => (entry.detail_json ?? '').includes(`"path":"${path}"`));
      expect(row).toBeDefined();
      expect(row).toMatchObject({ actor_sub: 'operator', project_id: docs.id });
      expect(row!.detail_json).toContain('a'.repeat(40));
      expect(row!.detail_json).toContain('f'.repeat(64));
    }
  });

  it('a draft-only compile does not move the generation (K20 trigger)', async () => {
    await ensureProjects();
    const before = await siteGeneration();
    await compileImport(operator(), batchOf([pageOf('draft-only.md', { draft: true })], 'notes'));
    expect(await siteGeneration()).toBe(before);
  });

  it('the namespace rule: a path outside the named project writes nothing (L10)', async () => {
    await ensureProjects();
    const counts = await tableCounts();
    const error = await rejection(compileImport(operator(), batchOf([pageOf('notes/takeover.md')], 'root')));
    expect(error).toBeInstanceOf(CompileError);
    expect(await tableCounts()).toEqual(counts);
    expect(await getPage(operator(), '/notes/takeover')).toBeNull();

    const missing = await rejection(compileImport(operator(), batchOf([pageOf('x.md')], 'ghost')));
    expect(missing).toBeInstanceOf(CompileError);
    expect(await tableCounts()).toEqual(counts);
  });

  it('the duplicate pair x.md and x/index.md refuses the whole batch, zero rows per table', async () => {
    await ensureProjects();
    const counts = await tableCounts();
    const error = await rejection(
      compileImport(
        operator(),
        batchOf([pageOf('dup/ok.md'), pageOf('x.md'), pageOf('x/index.md')], 'root'),
      ),
    );
    expect(error).toBeInstanceOf(CompileError);
    expect(error.message).toMatch(/duplicate/i);
    expect(await tableCounts()).toEqual(counts);
    expect(await getPage(operator(), '/dup/ok')).toBeNull();
  });

  it('the 51st page is refused with zero rows; 50 pages are one transaction of 200 statements (G-batch)', async () => {
    await ensureProjects();
    const counts = await tableCounts();
    const fiftyOne = Array.from({ length: MAX_COMPILE_PAGES + 1 }, (_, index) =>
      pageOf(`bulk51/page-${index}.md`, { level: 1 }),
    );
    const over = await rejection(compileImport(operator(), batchOf(fiftyOne, 'root')));
    expect(over).toBeInstanceOf(CompileError);
    expect(await tableCounts()).toEqual(counts);

    const fifty = Array.from({ length: MAX_COMPILE_PAGES }, (_, index) =>
      pageOf(`bulk50/page-${index}.md`, { level: 1 }),
    );
    const { result, batches, statements } = await countBatches(() =>
      compileImport(operator(), batchOf(fifty, 'root')),
    );
    expect(result.pages).toBe(MAX_COMPILE_PAGES);
    expect(batches).toBe(1);
    expect(statements).toBe(200);
    const after = await tableCounts();
    expect(after.pages - counts.pages).toBe(MAX_COMPILE_PAGES);
    expect(after.revisions - counts.revisions).toBe(MAX_COMPILE_PAGES);
    expect(after.attachments).toBe(counts.attachments);
    expect(after.audit - counts.audit).toBe(MAX_COMPILE_PAGES);
    const imported = await allRows<{ n: number }>(
      `SELECT count(*) AS n FROM audit WHERE action = 'compile_import' AND detail_json LIKE '%bulk50/%'`,
    );
    expect(imported[0].n).toBe(MAX_COMPILE_PAGES);
  });

  it('an invalid level or any malformed field refuses the whole batch before the first insert', async () => {
    await ensureProjects();
    const counts = await tableCounts();
    const cases: unknown[][] = [
      [pageOf('bad/level0.md', { level: 0 })],
      [pageOf('bad/level5.md', { level: 5 })],
      [pageOf('bad/level15.md', { level: 1.5 })],
      [pageOf('bad/title.md', { title: '   ' })],
      [pageOf('bad/body.md', { body_md: '\u4e00'.repeat(400_000) })],
      [pageOf('bad/description.md', { description: 'x'.repeat(1001) })],
      [pageOf('bad/order.md', { order: 1.5 })],
      [pageOf('bad/draft.md', { draft: 'yes' })],
      [pageOf('bad/path.txt')],
      [pageOf('../escape.md')],
      [pageOf('bad/percent%20.md')],
      [pageOf('bad/ok.md'), pageOf('bad/ok2.md', { level: 9 })],
    ];
    for (const pages of cases) {
      const error = await rejection(compileImport(operator(), batchOf(pages, 'root')));
      expect(error).toBeInstanceOf(CompileError);
    }
    expect(await tableCounts()).toEqual(counts);
    expect(await getPage(operator(), '/bad/ok')).toBeNull();
  });

  it('K12: a failing audit trigger refuses the whole batch, zero rows', async () => {
    await ensureProjects();
    const counts = await tableCounts();
    await failAuditInserts(true);
    try {
      const error = await rejection(
        compileImport(operator(), batchOf([pageOf('audit-fail/one.md'), pageOf('audit-fail/two.md')], 'root')),
      );
      expect(error.message).toMatch(/test audit failure/i);
    } finally {
      await failAuditInserts(false);
    }
    expect(await tableCounts()).toEqual(counts);
    expect(await getPage(operator(), '/audit-fail/one')).toBeNull();
  });

  it('a statement failing mid-batch (the throw) rolls back the whole batch', async () => {
    await ensureProjects();
    const counts = await tableCounts();
    await exec(
      `CREATE TRIGGER test_fail_revision BEFORE INSERT ON revisions
       WHEN NEW.body_md = 'boom' BEGIN SELECT RAISE(ABORT, 'test revision failure'); END`,
    );
    try {
      const error = await rejection(
        compileImport(
          operator(),
          batchOf([pageOf('midfail/ok.md'), pageOf('midfail/boom.md', { body_md: 'boom' })], 'root'),
        ),
      );
      expect(error.message).toMatch(/test revision failure/i);
    } finally {
      await exec('DROP TRIGGER IF EXISTS test_fail_revision');
    }
    expect(await tableCounts()).toEqual(counts);
    expect(await getPage(operator(), '/midfail/ok')).toBeNull();
  });

  it('F4: compiler rows carry origin_path = put path; a synced row is left alone (K14)', async () => {
    await ensureProjects();
    await compileImport(operator(), batchOf([pageOf('index.md', { level: 1 })], 'docs'));
    const home = await getPage(operator(), '/docs');
    expect(home?.origin_path).toBe('index.md');

    await exec(
      `INSERT INTO pages (project_id, path, title, status, source, origin_path)
       VALUES ((SELECT id FROM projects WHERE slug = 'root'), '/synced', 'Synced', 'published', 'repo', 'docs/synced.md')`,
    );
    await compileImport(operator(), batchOf([pageOf('synced.md')], 'root'));
    const synced = await allRows<{ origin_path: string; source: string; head_revision_id: number | null }>(
      `SELECT origin_path, source, head_revision_id FROM pages WHERE path = '/synced'`,
    );
    expect(synced).toEqual([{ origin_path: 'docs/synced.md', source: 'repo', head_revision_id: null }]);
  });

  it('F7: a batch with files is refused with zero rows', async () => {
    await ensureProjects();
    const counts = await tableCounts();
    const error = await rejection(
      compileImport(operator(), {
        ...batchOf([pageOf('files/one.md')], 'root'),
        files: [{ path: 'files/one.png' }],
      }),
    );
    expect(error).toBeInstanceOf(CompileError);
    expect(error.message).toMatch(/files/i);
    expect(await tableCounts()).toEqual(counts);
    expect(await getPage(operator(), '/files/one')).toBeNull();
  });

  it('F9: unbounded source_commit, compiler_sha256, title and order are refused before any write', async () => {
    await ensureProjects();
    const counts = await tableCounts();
    const cases: Record<string, unknown>[] = [
      { ...batchOf([pageOf('bounds/commit.md')], 'root'), source_commit: 'a'.repeat(129) },
      { ...batchOf([pageOf('bounds/sha.md')], 'root'), compiler_sha256: 'f'.repeat(63) },
      { ...batchOf([pageOf('bounds/title.md', { title: 't'.repeat(301) })], 'root') },
      { ...batchOf([pageOf('bounds/order-hi.md', { order: 1_000_001 })], 'root') },
      { ...batchOf([pageOf('bounds/order-lo.md', { order: -1 })], 'root') },
    ];
    for (const batch of cases) {
      const error = await rejection(compileImport(operator(), batch));
      expect(error).toBeInstanceOf(CompileError);
    }
    expect(await tableCounts()).toEqual(counts);
  });

  it('N4: a title is trimmed before the length check and stored trimmed', async () => {
    await ensureProjects();
    const title = ` ${'t'.repeat(300)} `;
    await compileImport(operator(), batchOf([pageOf('trim/title.md', { title })], 'root'));
    expect((await getPage(operator(), '/trim/title'))?.title).toBe('t'.repeat(300));
  });

  it('M1: a web page at the compiled path keeps its revision, sync_conflict names it, other entries land', async () => {
    await ensureProjects();
    await importPages(operator(), [{ path: '/docs/guide', title: 'Web Guide', level: 1, body_md: 'WEB CONTENT' }]);
    const before = await getPage(operator(), '/docs/guide');
    expect(before?.title).toBe('Web Guide');

    const result = await compileImport(
      operator(),
      batchOf([pageOf('guide.md', { title: 'Compiled' }), pageOf('other.md')], 'docs'),
    );

    const after = await getPage(operator(), '/docs/guide');
    expect(after?.title).toBe('Web Guide');
    expect(after?.body_md).toBe('WEB CONTENT');
    expect(after?.revision_id).toBe(before!.revision_id);
    const revisions = await allRows<{ n: number }>(
      `SELECT count(*) AS n FROM revisions r JOIN pages p ON p.id = r.page_id WHERE p.path = '/docs/guide'`,
    );
    expect(revisions[0].n).toBe(1);
    expect(await getPage(operator(), '/docs/other')).toMatchObject({
      title: 'Title other.md',
      status: 'published',
    });
    const conflicts = (await listAudit(operator(), 500)).filter(
      (row) => row.action === 'sync_conflict' && (row.detail_json ?? '').includes('/docs/guide'),
    );
    expect(conflicts).toHaveLength(1);
    expect(JSON.parse(conflicts[0].detail_json ?? '{}')).toMatchObject({
      path: '/docs/guide',
      source: 'web',
    });
    expect(result.pages).toBe(1);
    expect(result.revisions).toBe(1);
  });

  it('M1: a cross-project collision (root batch path owned by project x) audits sync_conflict and leaves the page', async () => {
    await ensureProjects();
    const existing = (await listProjects()).map((project) => project.slug);
    const rows = existing.map((slug) => ({ slug }));
    for (const slug of ['a', 'x']) if (!existing.includes(slug)) rows.push({ slug });
    if (rows.length > existing.length) await applyProjects(operator(), rows);
    await importPages(operator(), [{ path: '/x/y', title: 'X page', level: 1, body_md: 'x body' }]);
    const before = await getPage(operator(), '/x/y');
    expect(before?.title).toBe('X page');

    await compileImport(operator(), batchOf([pageOf('x/y.md'), pageOf('ok.md')], 'root'));

    const after = await getPage(operator(), '/x/y');
    expect(after?.title).toBe('X page');
    expect(after?.revision_id).toBe(before!.revision_id);
    expect(await getPage(operator(), '/ok')).toMatchObject({ title: 'Title ok.md', status: 'published' });
    const conflicts = (await listAudit(operator(), 500)).filter(
      (row) => row.action === 'sync_conflict' && (row.detail_json ?? '').includes('"/x/y"'),
    );
    expect(conflicts.length).toBeGreaterThanOrEqual(1);
    expect(JSON.parse(conflicts[conflicts.length - 1].detail_json ?? '{}')).toMatchObject({
      path: '/x/y',
      source: 'web',
    });
  });

  it('Low: an all-conflict batch reports conflicts and writes only the sync_conflict audit row', async () => {
    await ensureProjects();
    await importPages(operator(), [{ path: '/docs/all-conflict', title: 'Web Only', level: 1, body_md: 'WEB BODY' }]);
    const before = await getPage(operator(), '/docs/all-conflict');

    const result = await compileImport(
      operator(),
      batchOf([pageOf('all-conflict.md', { title: 'Compiled' })], 'docs'),
    );

    expect((result as { conflicts?: number }).conflicts).toBe(1);
    expect(result.pages).toBe(0);
    expect(result.revisions).toBe(0);
    expect(result.auditIds).toEqual([]);
    const after = await getPage(operator(), '/docs/all-conflict');
    expect(after?.title).toBe('Web Only');
    expect(after?.body_md).toBe('WEB BODY');
    expect(after?.revision_id).toBe(before!.revision_id);
    const conflict = (await listAudit(operator(), 500)).filter(
      (row) => row.action === 'sync_conflict' && (row.detail_json ?? '').includes('"/docs/all-conflict"'),
    );
    expect(conflict).toHaveLength(1);
    expect(JSON.parse(conflict[0].detail_json ?? '{}')).toMatchObject({
      path: '/docs/all-conflict',
      source: 'web',
    });
  });

  it('Low: a draft compile over a web page leaves the web page untouched and audits sync_conflict', async () => {
    await ensureProjects();
    await importPages(operator(), [{ path: '/docs/draft-web', title: 'Web Draft', level: 1, body_md: 'WEB BODY' }]);
    const before = await getPage(operator(), '/docs/draft-web');

    const result = await compileImport(
      operator(),
      batchOf([pageOf('draft-web.md', { title: 'Compiled', draft: true })], 'docs'),
    );

    expect((result as { conflicts?: number }).conflicts).toBe(1);
    expect(result.pages).toBe(0);
    expect(result.revisions).toBe(0);
    const after = await getPage(operator(), '/docs/draft-web');
    expect(after?.title).toBe('Web Draft');
    expect(after?.body_md).toBe('WEB BODY');
    expect(after?.revision_id).toBe(before!.revision_id);
    expect(after?.status).toBe('published');
    const conflict = (await listAudit(operator(), 500)).filter(
      (row) => row.action === 'sync_conflict' && (row.detail_json ?? '').includes('"/docs/draft-web"'),
    );
    expect(conflict).toHaveLength(1);
  });
});
