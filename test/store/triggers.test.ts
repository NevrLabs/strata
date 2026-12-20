import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

import { audit } from '../../src/store/audit';
import { createAttachment } from '../../src/store/attachments';
import { importPages } from '../../src/store/import';
import { getPage } from '../../src/store/pages';
import { applyProjects, listProjects, siteGeneration } from '../../src/store/projects';
import { createPushSource, markSourceRun, saveCursor, completeSource } from '../../src/store/sync';
import { saveRevision, type SaveInput } from '../../src/store/write';
import { archive, batchStatements, emptyMaintenance, exec, firstRow, allRows, restoreMaintenance, setPause } from '../archive';
import { operator, writer } from './fixtures';

const rejection = async (run: Promise<unknown>): Promise<Error> => {
  try {
    await run;
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
  throw new Error('expected rejection');
};

const expectPaused = async (sql: string, ...args: unknown[]): Promise<void> => {
  const error = await rejection(exec(sql, ...args));
  expect(error.message).toMatch(/paused/i);
};

const save = (path: string, overrides: Partial<SaveInput> = {}) =>
  saveRevision(writer(1), {
    path,
    title: path,
    level: 1,
    order: 0,
    description: '',
    body_md: `body of ${path}`,
    base_revision_id: null,
    ...overrides,
  });

interface WithdrawalRow {
  page_id: number;
  generation: number;
  state: string;
  keys_json: string;
}

const withdrawalsFor = (pageId: number) =>
  allRows<WithdrawalRow>('SELECT page_id, generation, state, keys_json FROM withdrawals WHERE page_id = ?', pageId);

describe('generation, pause and withdrawals triggers (N1, K20, L6)', () => {
  it('generation rises on projection-visible changes and not on a draft-only save or a cursor move', async () => {
    expect(await siteGeneration()).toBe(1);

    // A draft-only save (new draft page) bumps nothing.
    await save('/gen-draft');
    expect(await siteGeneration()).toBe(1);

    // Publishing a page bumps once.
    await importPages(operator(), [{ path: '/gen-pub', title: 'Gen', level: 1, body_md: 'published' }]);
    expect(await siteGeneration()).toBe(2);

    // A draft-only save on a published page bumps nothing.
    const published = await getPage(operator(), '/gen-pub');
    await save('/gen-pub', { base_revision_id: published!.revision_id, body_md: 'draft only' });
    expect(await siteGeneration()).toBe(2);

    // A reclassification bumps once.
    await importPages(operator(), [{ path: '/gen-pub', title: 'Gen', level: 2, body_md: 'reclassified' }]);
    expect(await siteGeneration()).toBe(3);

    // Attachment visibility: an insert and a level raise each bump.
    await importPages(operator(), [{ path: '/gen-att', title: 'Att', level: 1, body_md: 'with attachment' }]);
    const attPage = await getPage(operator(), '/gen-att');
    const beforeInsert = await siteGeneration();
    await env.FILES.put('1/gen-att.png', 'bytes');
    const attachmentId = await createAttachment(operator(), attPage!.id, {
      r2Key: 'gen-att.png',
      sniffedType: 'image/png',
      bytes: 5,
      sha256: 'g',
    });
    expect(await siteGeneration()).toBe(beforeInsert + 1);
    const beforeRaise = await siteGeneration();
    await exec('UPDATE attachments SET level = 4 WHERE id = ?', attachmentId);
    expect(await siteGeneration()).toBe(beforeRaise + 1);

    // A sync_sources row is not projection-visible content: creating or deleting
    // one bumps nothing, and a cursor move alone is not a content write.
    const beforeSource = await siteGeneration();
    const source = await createPushSource(operator(), { name: 'gen-src', path_prefix: '' });
    expect(await siteGeneration()).toBe(beforeSource);
    const beforeCursor = await siteGeneration();
    await saveCursor(source.id, 'cursor-1');
    await completeSource(source.id, 'sha-1');
    await markSourceRun(source.id);
    expect(await siteGeneration()).toBe(beforeCursor);
    await exec('DELETE FROM sync_sources WHERE id = ?', source.id);
    expect(await siteGeneration()).toBe(beforeCursor);
  });

  it('the write pause refuses INSERT, UPDATE and DELETE on the five tables, rolls back a batch, and lets sessions and audit pass', async () => {
    await applyProjects(operator(), [
      { slug: 'root' },
      { slug: 'pause-del' },
    ]);
    const delProject = (await listProjects()).find((project) => project.slug === 'pause-del')!;
    await importPages(operator(), [{ path: '/pause-page', title: 'Pause', level: 1, body_md: 'pause body' }]);
    const page = (await getPage(operator(), '/pause-page'))!;
    const inserted = await exec(
      `INSERT INTO attachments (project_id, page_id, r2_key, sniffed_type, bytes, sha256, level)
       VALUES (1, ?, '1/pause.png', 'image/png', 4, 'p', 1)`,
      page.id,
    );
    const attachmentId = inserted.lastRowId;
    const source = await createPushSource(operator(), { name: 'pause-src', path_prefix: '' });

    await setPause('build-1');
    try {
      // pages
      await expectPaused(
        `INSERT INTO pages (project_id, path, title, status, source) VALUES (1, '/pause-ins', 'X', 'draft', 'web')`,
      );
      await expectPaused(`UPDATE pages SET title = 'paused' WHERE id = ?`, page.id);
      await expectPaused(`DELETE FROM pages WHERE id = ?`, page.id);

      // revisions
      await expectPaused(
        `INSERT INTO revisions (project_id, page_id, body_md, title, level) VALUES (1, ?, 'x', 'X', 1)`,
        page.id,
      );
      await expectPaused(`UPDATE revisions SET title = 'paused' WHERE id = ?`, page.revision_id);
      await expectPaused(`DELETE FROM revisions WHERE id = ?`, page.revision_id);

      // attachments
      await expectPaused(
        `INSERT INTO attachments (project_id, page_id, r2_key, sniffed_type, bytes, sha256, level)
         VALUES (1, ?, '1/pause2.png', 'image/png', 4, 'p', 1)`,
        page.id,
      );
      await expectPaused(`UPDATE attachments SET level = 2 WHERE id = ?`, attachmentId);
      await expectPaused(`DELETE FROM attachments WHERE id = ?`, attachmentId);

      // sync_sources
      await expectPaused(
        `INSERT INTO sync_sources (project_id, repo, branch, glob, path_prefix) VALUES (1, 'paused', 'main', '**/*.md', '')`,
      );
      await expectPaused(`UPDATE sync_sources SET cursor = 'x' WHERE id = ?`, source.id);
      await expectPaused(`DELETE FROM sync_sources WHERE id = ?`, source.id);

      // projects
      await expectPaused(`INSERT INTO projects (slug) VALUES ('paused-proj')`);
      await expectPaused(`UPDATE projects SET source_kind = 'github_pull' WHERE id = 1`);
      await expectPaused(`DELETE FROM projects WHERE id = ?`, delProject.id);

      // sessions and audit are not paused.
      await exec(
        `INSERT INTO sessions (id_hash, sub, clearance, access_exp, expires_at) VALUES ('pause-session', 'sub', 1, 0, 0)`,
      );
      await exec(`INSERT INTO audit (actor_sub, action) VALUES ('pause-test', 'pause-ok')`);

      // One refused statement rolls the whole batch back: nothing of that batch lands.
      const batchError = await rejection(
        batchStatements([
          { sql: `INSERT INTO audit (actor_sub, action) VALUES ('pause-test', 'batch-row')` },
          { sql: `UPDATE pages SET title = 'batch' WHERE id = ?`, args: [page.id] },
        ]),
      );
      expect(batchError.message).toMatch(/paused/i);
      expect(
        await firstRow<{ n: number }>(`SELECT count(*) AS n FROM audit WHERE action = 'batch-row'`),
      ).toEqual({ n: 0 });
    } finally {
      await setPause(null);
    }

    // Writes work again once the pause is cleared.
    await exec(`UPDATE pages SET title = 'after pause' WHERE id = ?`, page.id);
    expect((await getPage(operator(), '/pause-page'))?.title).toBe('after pause');
  });

  it('withdrawals: a published page that stops being public writes one row with its key list; a draft writes none', async () => {
    await importPages(operator(), [{ path: '/wd-raise', title: 'Raise', level: 1, body_md: 'raise body' }]);
    const raise = (await getPage(operator(), '/wd-raise'))!;
    await env.FILES.put('1/wd-att.png', 'bytes');
    await createAttachment(operator(), raise.id, {
      r2Key: 'wd-att.png',
      sniffedType: 'image/png',
      bytes: 5,
      sha256: 'w',
    });
    expect(await withdrawalsFor(raise.id)).toEqual([]);
    await importPages(operator(), [{ path: '/wd-raise', title: 'Raise', level: 2, body_md: 'raised' }]);
    const raised = await withdrawalsFor(raise.id);
    expect(raised).toHaveLength(1);
    expect(raised[0].state).toBe('pending');
    expect(raised[0].generation).toBe(await siteGeneration());
    const raisedKeys = JSON.parse(raised[0].keys_json) as string[];
    expect(raisedKeys).toEqual(expect.arrayContaining(['/docs/wd-raise', '/docs/wd-raise.md', '1/wd-att.png']));

    // A draft that is archived writes nothing.
    await importPages(operator(), [
      { path: '/wd-draft', title: 'Draft', level: 1, draft: true, body_md: 'draft body' },
    ]);
    const draft = (await getPage(operator(), '/wd-draft'))!;
    const beforeArchive = await siteGeneration();
    await archive('/wd-draft');
    expect(await withdrawalsFor(draft.id)).toEqual([]);
    // Nor does it move the generation: nothing a reader could see changed.
    expect(await siteGeneration()).toBe(beforeArchive);

    // Archiving a published public page writes one row.
    await importPages(operator(), [{ path: '/wd-arch', title: 'Arch', level: 1, body_md: 'arch body' }]);
    const arch = (await getPage(operator(), '/wd-arch'))!;
    await archive('/wd-arch');
    const archived = await withdrawalsFor(arch.id);
    expect(archived).toHaveLength(1);
    expect(archived[0].generation).toBe(await siteGeneration());
    expect(JSON.parse(archived[0].keys_json)).toEqual(expect.arrayContaining(['/docs/wd-arch', '/docs/wd-arch.md']));

    // An attachment of a published page that stops being public writes one row.
    await importPages(operator(), [{ path: '/wd-attdel', title: 'AttDel', level: 1, body_md: 'att body' }]);
    const attPage = (await getPage(operator(), '/wd-attdel'))!;
    await env.FILES.put('1/wd-attdel.png', 'bytes');
    const attId = await createAttachment(operator(), attPage.id, {
      r2Key: 'wd-attdel.png',
      sniffedType: 'image/png',
      bytes: 5,
      sha256: 'a',
    });
    await exec('DELETE FROM attachments WHERE id = ?', attId);
    const attDeleted = await withdrawalsFor(attPage.id);
    expect(attDeleted).toHaveLength(1);
    expect(JSON.parse(attDeleted[0].keys_json)).toEqual(expect.arrayContaining(['1/wd-attdel.png']));

    // Deleting a published page writes one row with its attachment objects. Run
    // last: a deleted max rowid is reused by SQLite, which would make this
    // page's id alias an earlier page's withdrawals row in this test.
    await importPages(operator(), [{ path: '/wd-del', title: 'Del', level: 1, body_md: 'del body' }]);
    const del = (await getPage(operator(), '/wd-del'))!;
    await env.FILES.put('1/wd-del.png', 'bytes');
    await createAttachment(operator(), del.id, {
      r2Key: 'wd-del.png',
      sniffedType: 'image/png',
      bytes: 5,
      sha256: 'd',
    });
    await exec('DELETE FROM pages WHERE id = ?', del.id);
    const deleted = await withdrawalsFor(del.id);
    expect(deleted).toHaveLength(1);
    expect(deleted[0].generation).toBe(await siteGeneration());
    expect(JSON.parse(deleted[0].keys_json)).toEqual(
      expect.arrayContaining(['/docs/wd-del', '/docs/wd-del.md', '1/wd-del.png']),
    );
  });

  it('K12/L6: audit_no_delete refuses outside the maintenance window, admits inside it, and the maintenance row cannot be deleted', async () => {
    await audit(operator(), { action: 'window-row' });

    const refused = await rejection(exec('DELETE FROM audit'));
    expect(refused.message).toMatch(/append-only/i);

    const rowDelete = await rejection(exec('DELETE FROM maintenance'));
    expect(rowDelete.message).toMatch(/permanent/i);

    await exec('UPDATE maintenance SET purging = 1');
    await exec('DELETE FROM audit');
    await exec('UPDATE maintenance SET purging = 0');

    // Emptied by hand (the fixture drops the deletion trigger, deletes the row
    // and recreates the trigger): NULL is not 1, so a delete is still refused.
    await emptyMaintenance();
    try {
      await audit(operator(), { action: 'window-row-2' });
      const noRow = await rejection(exec('DELETE FROM audit'));
      expect(noRow.message).toMatch(/append-only/i);
    } finally {
      await restoreMaintenance();
    }
  });

  it('F2: an old-binary insert into revisions or attachments takes the project from its page', async () => {
    const current = (await listProjects()).map((project) => ({ slug: project.slug }));
    await applyProjects(operator(), [...current, { slug: 'f2' }]);
    const f2 = (await listProjects()).find((project) => project.slug === 'f2')!;
    await importPages(operator(), [
      { path: '/f2/non-root', title: 'Non-root', level: 1, body_md: 'non-root body' },
      { path: '/plain-root', title: 'Plain root', level: 1, body_md: 'root body' },
    ]);
    const nonRoot = (await getPage(operator(), '/f2/non-root'))!;
    const rootPage = (await getPage(operator(), '/plain-root'))!;
    expect(nonRoot.project_id).toBe(f2.id);
    expect(rootPage.project_id).toBe(1);

    // The old binary omits project_id: the column default is the root (1).
    await exec(
      `INSERT INTO revisions (page_id, base_revision_id, body_md, title, level) VALUES (?, ?, 'old non-root', 'Old Non-root', 1)`,
      nonRoot.id,
      nonRoot.revision_id,
    );
    expect((await firstRow<{ project_id: number }>(`SELECT project_id FROM revisions WHERE title = 'Old Non-root'`))?.project_id).toBe(f2.id);

    await exec(
      `INSERT INTO revisions (page_id, base_revision_id, body_md, title, level) VALUES (?, ?, 'old root', 'Old Root', 1)`,
      rootPage.id,
      rootPage.revision_id,
    );
    expect((await firstRow<{ project_id: number }>(`SELECT project_id FROM revisions WHERE title = 'Old Root'`))?.project_id).toBe(1);

    // A defaulted attachment insert moves the generation exactly as a correct
    // one does: never on its own, once at most through the corrective UPDATE.
    const before = await siteGeneration();
    await exec(
      `INSERT INTO attachments (page_id, r2_key, sniffed_type, bytes, sha256, level) VALUES (?, 'f2-old.png', 'image/png', 4, 'f2', 1)`,
      nonRoot.id,
    );
    expect((await firstRow<{ project_id: number }>(`SELECT project_id FROM attachments WHERE r2_key = 'f2-old.png'`))?.project_id).toBe(f2.id);
    const afterDefaulted = await siteGeneration();

    await exec(
      `INSERT INTO attachments (page_id, r2_key, sniffed_type, bytes, sha256, level) VALUES (?, 'f2-old-root.png', 'image/png', 4, 'f2r', 1)`,
      rootPage.id,
    );
    expect((await firstRow<{ project_id: number }>(`SELECT project_id FROM attachments WHERE r2_key = 'f2-old-root.png'`))?.project_id).toBe(1);

    expect([0, 1]).toContain(afterDefaulted - before);
    expect((await siteGeneration()) - afterDefaulted).toBe(afterDefaulted - before);

    // A draft page: the insert moves the generation not at all, whichever
    // project it names — nothing a reader could see has changed.
    await importPages(operator(), [
      { path: '/f2/draft-only', title: 'Draft only', level: 1, draft: true, body_md: 'draft body' },
    ]);
    const draftPage = (await getPage(operator(), '/f2/draft-only'))!;
    const beforeDraft = await siteGeneration();
    await exec(
      `INSERT INTO attachments (page_id, r2_key, sniffed_type, bytes, sha256, level) VALUES (?, 'f2-draft.png', 'image/png', 4, 'f2d', 1)`,
      draftPage.id,
    );
    expect((await firstRow<{ project_id: number }>(`SELECT project_id FROM attachments WHERE r2_key = 'f2-draft.png'`))?.project_id).toBe(f2.id);
    expect(await siteGeneration()).toBe(beforeDraft);
  });
});
