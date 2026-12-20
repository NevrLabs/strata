import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

import { listAudit } from '../../src/store/audit';
import { readAttachment } from '../../src/store/attachments';
import { ImportError, importPages } from '../../src/store/import';
import { getPage, listPages, visiblePaths } from '../../src/store/pages';
import { searchPages } from '../../src/store/search';
import { listProjects } from '../../src/store/projects';
import { getDiff, getRevision, listRevisions } from '../../src/store/revisions';
import { systemReader, upsertRepoPage } from '../../src/store/sync';
import { anonymousReader } from '../../src/store/types';
import { allRows, exec } from '../archive';
import { operator, seed } from './fixtures';

const projectId = async (slug: string): Promise<number> => {
  const project = (await listProjects()).find((row) => row.slug === slug);
  if (!project) throw new Error(`no project ${slug}`);
  return project.id;
};

const rejection = async (run: Promise<unknown>): Promise<Error> => {
  try {
    await run;
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
  throw new Error('expected rejection');
};

const otherPage = async (id: number, slug: string, path: string, title: string, body: string): Promise<number> => {
  const pid = await projectId(slug);
  await exec(
    `INSERT INTO pages (id, project_id, path, title, "order", status, source) VALUES (?, ?, ?, ?, 99, 'published', 'web')`,
    id,
    pid,
    path,
    title,
  );
  await exec(
    `INSERT INTO revisions (id, project_id, page_id, body_md, title, level) VALUES (?, ?, ?, ?, ?, 1)`,
    id,
    pid,
    id,
    body,
    title,
  );
  await exec('UPDATE pages SET head_revision_id = ?, published_revision_id = ? WHERE id = ?', id, id, id);
  return id;
};

describe('the namespace rule (N1, K2, K9, K14, L10)', () => {
  it('K2: a row of another project at the same path never reaches a reader', async () => {
    await seed();
    // The database refuses a row whose project is not its path's (0011's
    // pages_owner_insert), so the guard is dropped for this case: the reads
    // must still hide it.
    await exec(`DROP TRIGGER IF EXISTS pages_owner_insert`);
    await exec(`INSERT INTO projects (id, slug, source_kind) VALUES (2, 'b', 'wysiwyg')`);
    const bId = await projectId('b');
    // Project b holds the same path as the root's /public and an unseen /ghost-only.
    await otherPage(200, 'b', '/public', 'B public', 'B marker body');
    await otherPage(201, 'b', '/ghost-only', 'Ghost', 'Ghost marker body');
    const bRev = 200;
    await exec(
      `INSERT INTO attachments (id, project_id, page_id, r2_key, sniffed_type, bytes, sha256, level) VALUES (250, ?, 200, 'b/secret.png', 'image/png', 4, 'x', 1)`,
      bId,
    );
    // Stored, so the assertion below fails if readAttachment loses its namespace
    // predicate: a missing object also reads as null, which would prove nothing.
    await env.FILES.put('b/secret.png', 'bytes');

    const root = await getPage(anonymousReader, '/public');
    expect(root?.title).toBe('Public');
    expect(root?.body_md).toBe('A public page.');
    expect(root?.project_id).toBe(await projectId('root'));

    // A row whose stored project is not the one its path names behaves like absence.
    expect(await getPage(anonymousReader, '/ghost-only')).toBeNull();
    expect(await getRevision(anonymousReader, bRev)).toBeNull();
    expect(await listRevisions(anonymousReader, 200)).toEqual([]);
    expect(await getDiff(anonymousReader, root!.revision_id, bRev)).toBeNull();
    expect(await readAttachment(anonymousReader, 250)).toBeNull();

    const listed = await listPages(anonymousReader);
    expect(listed.map((page) => page.path)).toEqual(['/', '/public']);
    expect(listed.some((page) => page.title === 'Ghost' || page.title === 'B public')).toBe(false);
    expect(await searchPages(anonymousReader, 'ghost')).toEqual([]);
    expect(await searchPages(anonymousReader, 'marker')).toEqual([]);
    expect([...(await visiblePaths(anonymousReader, ['/public', '/ghost-only']))]).toEqual(['/public']);

    // An audit row naming the foreign page is not shown, even to the top level.
    await exec(
      `INSERT INTO audit (project_id, actor_sub, action, page_id, revision_id, to_level, detail_json)
       VALUES (?, 'reader', 'read', 200, 200, 1, '{"kind":"anonymous"}')`,
      bId,
    );
    const rows = await listAudit(operator(), 500);
    expect(rows.some((row) => row.page_id === 200)).toBe(false);
  });

  it('K9: (project_id, path) collides inside one project; the constraint itself allows the same path in two', async () => {
    // The same-path rows need the page guard dropped; see the K2 case above.
    await exec(`DROP TRIGGER IF EXISTS pages_owner_insert`);
    await exec(`INSERT INTO projects (id, slug, source_kind) VALUES (5, 'p2', 'wysiwyg')`);
    await exec(`INSERT INTO projects (id, slug, source_kind) VALUES (6, 'p3', 'wysiwyg')`);
    const p2 = await projectId('p2');
    const p3 = await projectId('p3');
    await exec(
      `INSERT INTO pages (id, project_id, path, title, status, source) VALUES (300, ?, '/same', 'Two', 'published', 'web')`,
      p2,
    );
    await exec(
      `INSERT INTO pages (id, project_id, path, title, status, source) VALUES (301, ?, '/same', 'Three', 'published', 'web')`,
      p3,
    );
    const rows = await allRows<{ id: number }>('SELECT id FROM pages WHERE path = ? ORDER BY id', '/same');
    expect(rows.map((row) => row.id)).toEqual([300, 301]);
    const collision = await rejection(
      exec(`INSERT INTO pages (project_id, path, title, status, source) VALUES (?, '/same', 'Dup', 'draft', 'web')`, p2),
    );
    expect(collision.message).toMatch(/UNIQUE constraint failed/i);
  });

  it('K14: a sync cannot overwrite a page another project owns', async () => {
    await exec(`INSERT INTO projects (id, slug, source_kind) VALUES (3, 'a', 'wysiwyg')`);
    await exec(`INSERT INTO projects (id, slug, source_kind) VALUES (4, 'x', 'wysiwyg')`);
    const aId = await projectId('a');
    const xId = await projectId('x');
    // Project x owns /x/y (the path names x).
    await importPages(operator(), [{ path: '/x/y', title: 'X page', level: 1, body_md: 'x body' }]);
    const before = await getPage(operator(), '/x/y');
    expect(before?.project_id).toBe(xId);

    // A push source bound to project a whose prefix accepts x/ tries x/y.md.
    const inserted = await exec(
      `INSERT INTO sync_sources (project_id, repo, branch, glob, path_prefix, push_token_hash)
       VALUES (?, 'a-name', NULL, '**/*.md', 'x/', 'hash-a')`,
      aId,
    );
    const source = { id: inserted.lastRowId, repo: 'a-name', project_id: aId };
    const outcome = await upsertRepoPage(systemReader, {
      source,
      projectId: aId,
      path: '/x/y',
      originPath: 'x/y.md',
      blobSha: 'evil-blob',
      title: 'Overwritten',
      level: 1,
      order: 0,
      body: 'evil body',
    });
    expect(outcome).toBe('conflict');
    const after = await getPage(operator(), '/x/y');
    expect(after?.title).toBe('X page');
    expect(after?.body_md).toBe('x body');
    const revisions = await listRevisions(operator(), before!.id);
    expect(revisions).toHaveLength(1);
  });

  it('L10: an ingest naming another project is refused, audited and writes nothing', async () => {
    // Created here as well, so the case stands alone under `-t`.
    await exec(`INSERT OR IGNORE INTO projects (id, slug, source_kind) VALUES (3, 'a', 'wysiwyg')`);
    await exec(`INSERT OR IGNORE INTO projects (id, slug, source_kind) VALUES (4, 'x', 'wysiwyg')`);
    const aId = await projectId('a');
    const xId = await projectId('x');

    const inserted = await exec(
      `INSERT INTO sync_sources (project_id, repo, branch, glob, path_prefix, push_token_hash)
       VALUES (?, 'a-owner', NULL, '**/*.md', 'x/', 'hash-l10')`,
      aId,
    );
    const outcome = await upsertRepoPage(systemReader, {
      source: { id: inserted.lastRowId, repo: 'a-owner', project_id: aId },
      projectId: aId,
      path: '/x/unclaimed',
      originPath: 'x/unclaimed.md',
      blobSha: 'b1',
      title: 'Unclaimed',
      level: 1,
      order: 0,
      body: 'body',
    });
    expect(outcome).toBe('conflict');
    expect(await getPage(operator(), '/x/unclaimed')).toBeNull();
    expect(await allRows('SELECT id FROM pages WHERE path = ?', '/x/unclaimed')).toEqual([]);

    // The import path names a project the same way, audits sync_conflict, and writes no page.
    const error = await rejection(
      importPages(operator(), [
        { path: '/x/imported', title: 'Imported', level: 1, body_md: 'body', project: 'a' },
      ]),
    );
    expect(error).toBeInstanceOf(ImportError);
    expect(await getPage(operator(), '/x/imported')).toBeNull();
    const rows = await listAudit(operator(), 500);
    const refused = rows.filter(
      (row) => row.action === 'sync_conflict' && (row.detail_json ?? '').includes('/x/imported'),
    );
    expect(refused).toHaveLength(1);
    expect(JSON.parse(refused[0].detail_json ?? '{}')).toMatchObject({ expected: 'x', named: 'a' });
    expect(await projectId('x')).toBe(xId);
  });
});
