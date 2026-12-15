/**
 * Spike #46b-1 parity harness. Runs the real store modules and
 * src/auth/sessions.ts against src/store/bun-db.ts and bun-migrate.ts under
 * Bun, with the virtual modules they import substituted by a Bun plugin.
 *
 * Also usable as a preload for the unchanged existing D1 test files:
 *   STRATA_PRELOAD=1 bun test --preload ./test/bun/db.test.ts test/store/pages.test.ts
 */
// @ts-expect-error Bun-only module; this tree has no @types/bun (spike #46b).
import { plugin } from 'bun';
// @ts-expect-error Bun-only module; this tree has no @types/bun (spike #46b).
import { describe, expect, it, mock } from 'bun:test';

import { openBunDb, type BunDb } from '../../src/store/bun-db';
import { applyMigrations, loadMigrations, migrate } from '../../src/store/bun-migrate';

interface BunBuild {
  onResolve(options: { filter: RegExp }, callback: () => { path: string; namespace: string }): void;
  onLoad(
    options: { filter: RegExp; namespace: string },
    callback: () => { contents: string; loader: 'js' },
  ): void;
}

const files = new Map<string, Uint8Array>();
const FILES = {
  async put(key: string, value: string | Uint8Array): Promise<void> {
    files.set(key, typeof value === 'string' ? new TextEncoder().encode(value) : value);
  },
  async get(key: string): Promise<{ size: number; body: Uint8Array } | null> {
    const value = files.get(key);
    return value === undefined ? null : { size: value.length, body: value };
  },
};

const runtime: { DB: unknown; FILES: unknown; OPERATOR_TOKEN: string } = {
  DB: null,
  FILES,
  OPERATOR_TOKEN: 'test-operator-token',
};
(globalThis as unknown as { __STRATA_ENV__: typeof runtime }).__STRATA_ENV__ = runtime;

plugin({
  name: 'strata-bun-spike-shims',
  setup(build: BunBuild) {
    build.onResolve({ filter: /^cloudflare:workers$/ }, () => ({
      path: 'cloudflare:workers',
      namespace: 'strata-workers',
    }));
    build.onLoad({ filter: /.*/, namespace: 'strata-workers' }, () => ({
      contents: 'export const env = globalThis.__STRATA_ENV__;',
      loader: 'js',
    }));
    build.onResolve({ filter: /^virtual:strata\/config$/ }, () => ({
      path: 'virtual:strata/config',
      namespace: 'strata-config',
    }));
    build.onLoad({ filter: /.*/, namespace: 'strata-config' }, () => ({
      contents:
        'export const LEVELS = ["Public", "Internal", "Confidential", "Restricted"];\nexport const TOP_LEVEL = 4;\n',
      loader: 'js',
    }));
  },
});

const allMigrations = loadMigrations('migrations');

const prepare = (db: BunDb) => db.prepare.bind(db);
const batch = (db: BunDb) => db.batch.bind(db);

const caseRun = async (label: string, fn: () => Promise<void>): Promise<void> => {
  try {
    await fn();
    console.log(`SPIKE_RESULT label=${label} rc=0`);
  } catch (error) {
    console.error(`SPIKE_RESULT label=${label} rc=1`);
    throw error;
  }
};

async function rejection(run: Promise<unknown>): Promise<Error> {
  try {
    await run;
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
  throw new Error('expected rejection');
}

if (process.env.STRATA_PRELOAD === '1') {
  // Unchanged existing D1 test files import `vitest`; map it to Bun's runner.
  mock.module('vitest', () => ({ describe, expect, it }));
  const db = openBunDb(':memory:');
  applyMigrations(db.raw, allMigrations);
  runtime.DB = db;
} else {
  const pages = await import('../../src/store/pages');
  const write = await import('../../src/store/write');
  const sync = await import('../../src/store/sync');
  const audit = await import('../../src/store/audit');
  const levels = await import('../../src/store/levels');
  const revisions = await import('../../src/store/revisions');
  const search = await import('../../src/store/search');
  const importer = await import('../../src/store/import');
  const sessions = await import('../../src/auth/sessions');
  const cookies = await import('../../src/auth/cookies');
  const types = await import('../../src/store/types');
  const fixtures = await import('../store/fixtures');
  const archiveHelpers = await import('../archive');
  const syncDb = await import('../sync/db');

  const anon = types.anonymousReader;

  const fresh = async (): Promise<BunDb> => {
    const db = openBunDb(':memory:');
    applyMigrations(db.raw, allMigrations);
    runtime.DB = db;
    return db;
  };

  describe('spike 46b-1 parity over bun:sqlite', () => {
    it('migrate fresh', () =>
      caseRun('migrate-fresh', async () => {
        const db = openBunDb(':memory:');
        const applied = migrate(db.raw);
        expect(applied).toEqual(allMigrations.map((migration) => migration.name));
        expect(applied).toHaveLength(8);
        const prep = prepare(db);
        expect(await prep('PRAGMA foreign_keys').first()).toEqual({ foreign_keys: 1 });
        expect((await prep('PRAGMA foreign_key_check').all()).results).toEqual([]);
        const ledger = await prep(
          'SELECT name, checksum FROM strata_migrations ORDER BY rowid',
        ).all<{ name: string; checksum: string }>();
        expect(ledger.results.map((row) => row.name)).toEqual(
          allMigrations.map((migration) => migration.name),
        );
        for (const row of ledger.results) {
          const migration = allMigrations.find((candidate) => candidate.name === row.name);
          expect(row.checksum).toBe(migration?.checksum);
        }
        runtime.DB = db;
        expect(await pages.getPage(anon, '/')).toMatchObject({
          path: '/',
          title: 'Welcome',
          status: 'published',
          level: 1,
        });
        expect(await pages.getPage(anon, '/nope')).toBeNull();
        expect(migrate(db.raw)).toEqual([]);
      }));

    it('migrate populated 0008', () =>
      caseRun('migrate-populated-0008', async () => {
        const db = openBunDb(':memory:');
        const early = applyMigrations(db.raw, allMigrations.slice(0, 7));
        expect(early).toHaveLength(7);
        const prep = prepare(db);
        await prep('INSERT INTO sync_sources (id, repo, branch) VALUES (?, ?, ?)')
          .bind(7, 'acme/docs', 'main')
          .run();
        await prep(
          "INSERT INTO pages (id, path, title, status, source, sync_source_id, origin_path) VALUES (?, ?, ?, 'published', 'repo', ?, ?)",
        )
          .bind(7, '/kept', 'Kept', 7, 'docs/kept.md')
          .run();
        expect(applyMigrations(db.raw, allMigrations)).toEqual(['0008_push_sync.sql']);
        runtime.DB = db;
        expect(await syncDb.readSyncSource(7)).toMatchObject({ id: 7, repo: 'acme/docs', branch: 'main' });
        expect(
          await prep('SELECT sync_source_id, status, source FROM pages WHERE id = 7').first(),
        ).toEqual({ sync_source_id: 7, status: 'published', source: 'repo' });
        expect((await prep('PRAGMA foreign_key_check').all()).results).toEqual([]);
        expect(await prep('PRAGMA foreign_keys').first()).toEqual({ foreign_keys: 1 });
      }));

    it('migrate refuses drifted history', () =>
      caseRun('migrate-drift', async () => {
        const db = openBunDb(':memory:');
        migrate(db.raw);
        const prep = prepare(db);
        await prep("UPDATE strata_migrations SET checksum = 'tampered' WHERE name = '0001_init.sql'").run();
        expect(() => migrate(db.raw)).toThrow(/checksum/i);
        const other = openBunDb(':memory:');
        migrate(other.raw);
        const prepOther = prepare(other);
        await prepOther(
          "INSERT INTO strata_migrations (name, checksum) VALUES ('0099_fake.sql', 'x')",
        ).run();
        expect(() => migrate(other.raw)).toThrow(/migration history drift/i);
      }));

    it('page write and read', () =>
      caseRun('page-write-read', async () => {
        await fresh();
        await fixtures.seed();
        expect((await pages.getPage(anon, '/'))?.title).toBe('Welcome');
        expect(await pages.getPage(anon, '/internal')).toBeNull();
        expect((await pages.listPages(anon)).map((page) => page.path)).toEqual(['/', '/public']);
        expect(
          [...(await pages.visiblePaths(fixtures.readerAt(2), ['/public', '/internal', '/secret', '/nope']))].sort(),
        ).toEqual(['/internal', '/public']);

        const saved = await write.saveRevision(fixtures.writer(1), {
          path: '/fresh',
          title: 'Fresh',
          level: 1,
          order: 0,
          description: '',
          body_md: 'body of /fresh',
          base_revision_id: null,
        });
        expect(saved.created).toBe(true);
        expect(await write.editorTarget(fixtures.writer(1), '/fresh')).toMatchObject({
          head_revision_id: saved.revision_id,
          body_md: 'body of /fresh',
          level: 1,
        });
        expect(await pages.getPage(anon, '/fresh')).toBeNull();

        const published = await write.publishRevision(fixtures.writer(1), {
          path: '/fresh',
          revision_id: saved.revision_id,
          base_published_revision_id: null,
        });
        expect(published).toEqual({ page_id: saved.page_id, revision_id: saved.revision_id });
        expect(await pages.getPage(anon, '/fresh')).toMatchObject({
          revision_id: saved.revision_id,
          body_md: 'body of /fresh',
          title: 'Fresh',
          status: 'published',
        });
      }));

    it('revision history and diff visibility', () =>
      caseRun('revision-history', async () => {
        await fresh();
        await fixtures.seed();
        const welcome = await pages.getPage(anon, '/');
        const visible = await revisions.listRevisions(anon, welcome!.id);
        expect(visible).toHaveLength(1);
        expect((await revisions.getRevision(anon, welcome!.revision_id))?.id).toBe(welcome!.revision_id);
        const internal = await pages.getPage(fixtures.readerAt(2), '/internal');
        expect(await revisions.getRevision(anon, internal!.revision_id)).toBeNull();
        expect(await revisions.getRevision(anon, 999_999)).toBeNull();
        const draft = await pages.getPage(fixtures.writer(1), '/draft');
        const draftHistory = await revisions.listRevisions(fixtures.writer(1), draft!.id);
        expect(draftHistory.length).toBeGreaterThanOrEqual(1);
        expect(draftHistory[0].id).toBe(draft!.revision_id);
        expect(await revisions.listRevisions(anon, draft!.id)).toEqual([]);
        expect(await revisions.getDiff(anon, welcome!.revision_id, internal!.revision_id)).toBeNull();
        expect(await revisions.getDiff(fixtures.readerAt(2), welcome!.revision_id, internal!.revision_id)).toBeNull();
        expect(await revisions.getDiff(anon, welcome!.revision_id, 999_999)).toBeNull();

        const publicPage = await pages.getPage(anon, '/public');
        const before = await write.editorTarget(fixtures.writer(1), '/public');
        const saved = await write.saveRevision(fixtures.writer(1), {
          path: '/public',
          title: 'Public',
          level: 1,
          order: 1,
          description: 'a label',
          body_md: 'second body',
          base_revision_id: before!.head_revision_id,
        });
        expect(await revisions.getDiff(fixtures.writer(1), publicPage!.revision_id, saved.revision_id)).toMatchObject({
          before: { id: publicPage!.revision_id, body_md: 'A public page.' },
          after: { id: saved.revision_id, body_md: 'second body', page_id: publicPage!.id },
        });
        await archiveHelpers.archive('/internal');
        expect(await revisions.getRevision(fixtures.readerAt(2), internal!.revision_id)).toBeNull();
        expect(await revisions.getRevision(fixtures.writer(4), internal!.revision_id)).toBeNull();
        expect(await revisions.listRevisions(fixtures.writer(4), internal!.id)).toEqual([]);
        expect(await pages.getPage(fixtures.readerAt(2), '/internal')).toBeNull();
      }));

    it('unique collisions and save races', () =>
      caseRun('unique-collision', async () => {
        const db = await fresh();
        const prep = prepare(db);
        await prep("INSERT INTO pages (path, title) VALUES ('/dup', 'Dup')").run();
        const pageError = await rejection(prep("INSERT INTO pages (path, title) VALUES ('/dup', 'Dup2')").run());
        expect(pageError).toBeInstanceOf(Error);
        expect(pageError.message).toMatch(/UNIQUE constraint failed/i);
        const pageId = await prep("SELECT id FROM pages WHERE path = '/dup'").first<{ id: number }>();
        await prep("INSERT INTO revisions (page_id, base_revision_id, body_md, title, level) VALUES (?, NULL, 'a', 'A', 1)")
          .bind(pageId!.id)
          .run();
        const revisionError = await rejection(
          prep("INSERT INTO revisions (page_id, base_revision_id, body_md, title, level) VALUES (?, NULL, 'b', 'B', 1)")
            .bind(pageId!.id)
            .run(),
        );
        expect(revisionError.message).toMatch(/UNIQUE constraint failed/i);

        await fresh();
        await fixtures.seed();
        const base = (await write.editorTarget(fixtures.writer(1), '/public'))!.head_revision_id;
        const race = await Promise.allSettled([
          write.saveRevision(fixtures.writer(1), {
            path: '/public',
            title: 'Public',
            level: 1,
            order: 1,
            description: '',
            body_md: 'a',
            base_revision_id: base,
          }),
          write.saveRevision(fixtures.writer(1), {
            path: '/public',
            title: 'Public',
            level: 1,
            order: 1,
            description: '',
            body_md: 'b',
            base_revision_id: base,
          }),
        ]);
        expect(race.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
        const rejected = race.filter((result) => result.status === 'rejected') as PromiseRejectedResult[];
        expect(rejected).toHaveLength(1);
        expect(rejected[0].reason).toBeInstanceOf(write.WriteError);
        expect(rejected[0].reason.status).toBe(409);
        expect((await write.editorTarget(fixtures.writer(1), '/public'))?.body_md).toMatch(/^[ab]$/);

        const firstRace = await Promise.allSettled([
          write.saveRevision(fixtures.writer(1), {
            path: '/race',
            title: 'Race',
            level: 1,
            order: 0,
            description: '',
            body_md: 'a',
            base_revision_id: null,
          }),
          write.saveRevision(fixtures.writer(1), {
            path: '/race',
            title: 'Race',
            level: 1,
            order: 0,
            description: '',
            body_md: 'b',
            base_revision_id: null,
          }),
        ]);
        expect(firstRace.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
        const firstRejected = firstRace.filter((result) => result.status === 'rejected') as PromiseRejectedResult[];
        expect(firstRejected).toHaveLength(1);
        expect(firstRejected[0].reason).toBeInstanceOf(write.WriteError);
        expect(firstRejected[0].reason.status).toBe(409);
        expect((await write.editorTarget(fixtures.writer(1), '/race'))?.body_md).toMatch(/^[ab]$/);
      }));

    it('batch ordering and rollback', () =>
      caseRun('batch-rollback', async () => {
        const db = await fresh();
        const prep = prepare(db);
        const runBatch = batch(db);
        const ok = await runBatch([
          prep("INSERT INTO pages (path, title) VALUES ('/b1', 'B1')"),
          prep("INSERT INTO pages (path, title) VALUES ('/b2', 'B2')"),
          prep("SELECT path FROM pages WHERE path LIKE '/b%' ORDER BY path"),
        ]);
        expect(ok).toHaveLength(3);
        expect(ok.map((result) => result.meta.changes)).toEqual([1, 1, 0]);
        expect(ok[2].results).toEqual([{ path: '/b1' }, { path: '/b2' }]);
        expect(ok[0].success).toBe(true);

        const unique = await rejection(
          runBatch([
            prep("INSERT INTO pages (path, title) VALUES ('/rb', 'RB')"),
            prep("INSERT INTO pages (path, title) VALUES ('/b1', 'dup')"),
          ]),
        );
        expect(unique.message).toMatch(/UNIQUE constraint failed/i);
        expect(await prep("SELECT path FROM pages WHERE path = '/rb'").first()).toBeNull();

        await fixtures.seed();
        const auditId = (await prep('SELECT id FROM audit ORDER BY id LIMIT 1').first<{ id: number }>())!.id;
        const trigger = await rejection(
          runBatch([
            prep("INSERT INTO pages (path, title) VALUES ('/trig', 'Trig')"),
            prep("UPDATE audit SET action = 'tamper' WHERE id = ?").bind(auditId),
          ]),
        );
        expect(trigger.message).toMatch(/append-only/i);
        expect(await prep("SELECT path FROM pages WHERE path = '/trig'").first()).toBeNull();
      }));

    it('changes() and last_row_id per statement', () =>
      caseRun('changes-semantics', async () => {
        const db = await fresh();
        const prep = prepare(db);
        const runBatch = batch(db);
        const inserted = await prep('INSERT INTO pages (path, title) VALUES (?, ?)').bind('/c1', 'C1').run();
        expect(inserted.success).toBe(true);
        expect(inserted.results).toEqual([]);
        expect(inserted.meta.changes).toBe(1);
        const id = inserted.meta.last_row_id;
        expect(Number.isSafeInteger(id)).toBe(true);
        expect(id).toBeGreaterThan(0);
        expect(
          await prep('SELECT id, path, title, origin_path FROM pages WHERE id = ?').bind(id).first(),
        ).toEqual({ id, path: '/c1', title: 'C1', origin_path: null });

        expect(
          (await prep('UPDATE pages SET title = ? WHERE path = ?').bind('X', '/c1').run()).meta.changes,
        ).toBe(1);
        expect((await prep("UPDATE pages SET title = 'X' WHERE path = '/missing'").run()).meta.changes).toBe(0);
        const emptyInsert = await prep(
          "INSERT INTO revisions (page_id, base_revision_id, body_md, title, level) SELECT p.id, p.head_revision_id, 'b', 't', 1 FROM pages p WHERE p.path = '/missing'",
        ).run();
        expect(emptyInsert.meta).toEqual({ changes: 0, last_row_id: 0 });
        expect(emptyInsert.results).toEqual([]);

        const selected = await prep("SELECT title FROM pages WHERE path = '/c1'").all<{ title: string }>();
        expect(selected.meta.changes).toBe(0);
        expect(selected.results).toEqual([{ title: 'X' }]);

        const changed = await runBatch([
          prep("UPDATE pages SET title = 'Y' WHERE path = '/c1'"),
          prep("UPDATE pages SET title = 'Z' WHERE path = '/missing'"),
          prep("UPDATE pages SET title = 'W' WHERE path = '/c1'"),
        ]);
        expect(changed.map((result) => result.meta.changes)).toEqual([1, 0, 1]);
        expect((await prep("SELECT title FROM pages WHERE path = '/c1'").first())).toEqual({ title: 'W' });

        const inserts = await runBatch([
          prep("INSERT INTO pages (path, title) VALUES ('/c2', 'C2')"),
          prep("INSERT INTO pages (path, title) VALUES ('/c3', 'C3')"),
        ]);
        const rows = await prep("SELECT id, path FROM pages WHERE path IN ('/c2', '/c3') ORDER BY path").all<{
          id: number;
          path: string;
        }>();
        expect(inserts[0].meta.last_row_id).toBe(rows.results[0].id);
        expect(inserts[1].meta.last_row_id).toBe(rows.results[1].id);
        expect(inserts[0].meta.last_row_id).not.toBe(inserts[1].meta.last_row_id);
      }));

    it('JSON and null binds', () =>
      caseRun('json-null-binds', async () => {
        const db = await fresh();
        await fixtures.seed();
        const prep = prepare(db);
        const many = [...Array.from({ length: 149 }, (_, index) => `/missing/${index}`), '/public'];
        expect([...(await pages.visiblePaths(anon, many))]).toEqual(['/public']);
        expect([...(await pages.visiblePaths(anon, []))]).toEqual([]);
        expect(
          await prep("SELECT json_extract(?, '$.a') AS v, ? AS n, ? AS s, json_array_length(?) AS len")
            .bind(JSON.stringify({ a: 1 }), null, 'x', '[]')
            .first(),
        ).toEqual({ v: 1, n: null, s: 'x', len: 0 });
        const each = await prep('SELECT value FROM json_each(?) ORDER BY value')
          .bind(JSON.stringify(['a', 'b']))
          .all<{ value: string }>();
        expect(each.results).toEqual([{ value: 'a' }, { value: 'b' }]);
        expect((await prep('SELECT value FROM json_each(?)').bind('[]').all()).results).toEqual([]);
        const detail = await prep(
          "SELECT detail_json FROM audit WHERE action = 'operator_import' LIMIT 1",
        ).first<{ detail_json: string }>();
        expect(JSON.parse(detail!.detail_json)).toHaveProperty('path');
      }));

    it('two-entry import', () =>
      caseRun('two-entry-import', async () => {
        const db = await fresh();
        const prep = prepare(db);
        const ids = await importer.importPages(fixtures.operator(), [
          { path: '/audited', title: 'Audited', level: 2, body_md: 'one' },
          { path: '/audited-two', title: 'Audited Two', level: 2, body_md: 'two' },
        ]);
        expect(ids).toHaveLength(2);
        expect(new Set(ids).size).toBe(2);
        const rows = await audit.listAudit(fixtures.operator(), 100);
        for (const [index, path] of ['/audited', '/audited-two'].entries()) {
          const imported = await pages.getPage(fixtures.operator(), path);
          expect(imported?.revision_id).toBe(ids[index]);
          expect((await revisions.getRevision(fixtures.operator(), ids[index]))?.body_md).toBe(
            index === 0 ? 'one' : 'two',
          );
          const row = rows.find(
            (entry) => entry.action === 'operator_import' && entry.detail_json?.includes(`"${path}"`),
          );
          expect(row).toMatchObject({
            page_id: imported!.id,
            revision_id: imported!.revision_id,
            to_level: 2,
            from_level: null,
          });
        }

        const before = (await audit.listAudit(fixtures.operator(), 100)).length;
        const invalid = await rejection(
          importer.importPages(fixtures.operator(), [
            { path: '/atomic/ok', title: 'Atomic', level: 1, body_md: 'ok' },
            { path: '/atomic/big', title: 'Big', level: 1, body_md: '\u4e00'.repeat(400_000) },
          ]),
        );
        expect(invalid).toBeInstanceOf(importer.ImportError);
        expect(await pages.getPage(fixtures.operator(), '/atomic/ok')).toBeNull();
        expect((await audit.listAudit(fixtures.operator(), 100)).length).toBe(before);
      }));

    it('audit K12 visibility and append-only triggers', () =>
      caseRun('audit-k12', async () => {
        const db = await fresh();
        const prep = prepare(db);
        const admin = fixtures.operator();
        await fixtures.seed();
        const secret = await pages.getPage(fixtures.readerAt(fixtures.TOP), '/secret');
        const lower = await pages.getPage(fixtures.readerAt(2), '/internal');
        await audit.auditRead(fixtures.readerAt(fixtures.TOP), secret!, fixtures.TOP);
        expect(audit.auditRead(fixtures.readerAt(2), lower!, fixtures.TOP)).toBeUndefined();
        const reads = (await audit.listAudit(admin)).filter((row) => row.action === 'read');
        expect(reads).toHaveLength(1);
        expect(reads[0]).toMatchObject({ page_id: secret!.id, to_level: fixtures.TOP, actor_sub: 'reader' });
        expect(await audit.listAudit(anon)).toEqual([]);

        const step = (level: number, body: string) => [{ path: '/ladder', title: 'Ladder', level, body_md: body }];
        await importer.importPages(admin, step(1, 'one'));
        await importer.importPages(admin, step(4, 'two'));
        await importer.importPages(admin, step(2, 'three'));
        await importer.importPages(admin, [{ path: '/lowered', title: 'Lowered', level: 4, body_md: 'four' }]);
        await importer.importPages(admin, [
          { path: '/lowered', title: 'Lowered', level: 2, body_md: 'draft', draft: true },
        ]);
        const lowered = (await pages.getPage(admin, '/lowered'))!;
        await audit.audit(admin, { action: 'save', pageId: lowered.id, detail: { note: 'draft' } });
        await audit.audit(fixtures.operator(2), {
          action: 'sync_source_create',
          detail: { repo: 'acme', path_prefix: 'docs/' },
        });
        const manager = fixtures.operator(2);
        const rows = await audit.listAudit(manager, 100);
        const hidden = new Set<number>();
        for (const path of ['/secret', '/secret/deeper', '/lowered']) hidden.add((await pages.getPage(admin, path))!.id);
        const ladderPage = (await pages.getPage(admin, '/ladder'))!.id;
        expect(rows.length).toBeGreaterThan(0);
        expect(rows.some((row) => row.page_id !== null && hidden.has(row.page_id))).toBe(false);
        expect(rows.some((row) => (row.from_level ?? 0) > 2 || (row.to_level ?? 0) > 2)).toBe(false);
        expect(rows.filter((row) => row.page_id === ladderPage).map((row) => row.to_level)).toEqual([1]);
        expect(rows.some((row) => row.page_id !== null && !hidden.has(row.page_id) && row.page_id !== ladderPage)).toBe(
          true,
        );
        expect(rows.some((row) => row.page_id === null && row.action === 'sync_source_create')).toBe(true);
        const all = await audit.listAudit(admin, 100);
        expect(all.length).toBeGreaterThan(rows.length);
        expect(all.some((row) => row.page_id !== null && hidden.has(row.page_id))).toBe(true);

        await batch(db)([audit.auditStatement(admin, { action: 'manual', detail: { k: 'v' } })]);
        const manual = await prep("SELECT detail_json FROM audit WHERE action = 'manual'").first<{
          detail_json: string;
        }>();
        expect(JSON.parse(manual!.detail_json)).toEqual({ k: 'v' });
        const updateError = await rejection(prep("UPDATE audit SET action = 'tamper'").run());
        expect(updateError.message).toMatch(/append-only/i);
        const deleteError = await rejection(prep('DELETE FROM audit').run());
        expect(deleteError.message).toMatch(/append-only/i);
      }));

    it('levels', () =>
      caseRun('levels', async () => {
        await fresh();
        expect(await levels.maxStoredLevel()).toBeNull();
        expect(await levels.levelsFit()).toBe(true);
        await importer.importPages(fixtures.operator(), [
          { path: '/ladder', title: 'Ladder', level: 1, body_md: 'x' },
        ]);
        expect(await levels.maxStoredLevel()).toBe(1);
        expect(await levels.levelsFit()).toBe(true);
        await archiveHelpers.setRevisionLevel('/ladder', fixtures.TOP + 1);
        expect(await levels.maxStoredLevel()).toBe(fixtures.TOP + 1);
        expect(await levels.levelsFit()).toBe(false);
        expect(levels.ladderFits(null)).toBe(true);
        expect(levels.ladderFits(fixtures.TOP)).toBe(true);
        expect(levels.ladderFits(fixtures.TOP + 1)).toBe(false);
      }));

    it('search', () =>
      caseRun('search', async () => {
        await fresh();
        await fixtures.seed();
        expect((await search.searchPages(anon, 'page')).map((hit) => hit.path).sort()).toEqual(['/', '/public']);
        const level2 = await search.searchPages(fixtures.readerAt(2), 'page');
        expect(level2.map((hit) => hit.path)).toContain('/internal');
        expect(level2.map((hit) => hit.path)).not.toContain('/secret');
        await importer.importPages(fixtures.operator(), [
          { path: '/visible', title: 'Visible', level: 1, body_md: 'the needle is here' },
          { path: '/hidden', title: 'Hidden', level: 4, body_md: 'the needle is also here' },
        ]);
        const hits = await search.searchPages(anon, 'needle');
        expect(hits.map((hit) => hit.path)).toEqual(['/visible']);
        expect(hits[0].snippet).toContain('needle');
        for (const query of ['%', '_', '\\', '"', "'; DROP TABLE pages; --"]) {
          expect(Array.isArray(await search.searchPages(anon, query))).toBe(true);
        }
        expect(await search.searchPages(anon, '%')).toEqual([]);
        await importer.importPages(
          fixtures.operator(),
          Array.from({ length: 25 }, (_, index) => ({
            path: `/bulk/${index}`,
            title: `Bulk ${index}`,
            level: 1,
            order: 100 + index,
            body_md: 'bulkword',
          })),
        );
        expect(await search.searchPages(anon, 'bulkword')).toHaveLength(20);
      }));

    it('sessions and the refresh-lock race', () =>
      caseRun('sessions-refresh-lock', async () => {
        const db = await fresh();
        const sessionDb = { DB: db as unknown as import('../../src/auth/sessions').SessionDb['DB'] };
        const now = Math.floor(Date.now() / 1000);
        const id = await sessions.createSession(sessionDb, {
          sub: 'user-1',
          name: 'Ada',
          clearance: 3,
          perms: ['page:write', 'page:classify'],
          refreshEnc: 'sealed-r',
          idTokenEnc: null,
          accessExp: now + 300,
          expiresAt: now + sessions.DAY,
        });
        const idHash = await cookies.sha256Hex(id);
        expect(await sessions.readSession(sessionDb, idHash)).toMatchObject({
          idHash,
          sub: 'user-1',
          name: 'Ada',
          clearance: 3,
          perms: ['page:write', 'page:classify'],
          refreshEnc: 'sealed-r',
          idTokenEnc: null,
          accessExp: now + 300,
          expiresAt: now + sessions.DAY,
        });
        const unnamed = await sessions.createSession(sessionDb, {
          sub: 'user-2',
          clearance: 1,
          perms: [],
          refreshEnc: null,
          idTokenEnc: null,
          accessExp: now + 300,
          expiresAt: now + sessions.DAY,
        });
        const unnamedRow = await sessions.readSession(sessionDb, await cookies.sha256Hex(unnamed));
        expect(unnamedRow?.name).toBeNull();
        expect(unnamedRow?.perms).toEqual([]);

        const [firstClaim, secondClaim] = await Promise.all([
          sessions.claimRefreshLock(sessionDb, idHash, now, now + 30),
          sessions.claimRefreshLock(sessionDb, idHash, now, now + 30),
        ]);
        expect([firstClaim, secondClaim].filter(Boolean)).toHaveLength(1);
        expect(await sessions.claimRefreshLock(sessionDb, idHash, now, now + 60)).toBe(false);
        expect(await sessions.claimRefreshLock(sessionDb, idHash, now + 31, now + 61)).toBe(true);
        await sessions.saveRefreshedSession(sessionDb, idHash, {
          clearance: 4,
          perms: ['page:write', 'page:classify', 'space:manage'],
          refreshEnc: 'new-r',
          idTokenEnc: 'id-tok',
          accessExp: now + 600,
          expiresAt: now + 2 * sessions.DAY,
        });
        expect(await sessions.readSession(sessionDb, idHash)).toMatchObject({
          clearance: 4,
          perms: ['page:write', 'page:classify', 'space:manage'],
          refreshEnc: 'new-r',
          idTokenEnc: 'id-tok',
          accessExp: now + 600,
          expiresAt: now + 2 * sessions.DAY,
        });
        const lock = await prepare(db)('SELECT refresh_lock_until FROM sessions WHERE id_hash = ?')
          .bind(idHash)
          .first<{ refresh_lock_until: number | null }>();
        expect(lock?.refresh_lock_until).toBeNull();
        await sessions.releaseRefreshLock(sessionDb, idHash);
        expect(await sessions.claimRefreshLock(sessionDb, idHash, now, now + 30)).toBe(true);
        await sessions.deleteSession(sessionDb, idHash);
        expect(await sessions.readSession(sessionDb, idHash)).toBeNull();
        expect(await sessions.claimRefreshLock(sessionDb, 'missing', now, now + 30)).toBe(false);
      }));

    it('sync ownership and push sources', () =>
      caseRun('sync-ownership', async () => {
        const db = await fresh();
        const operator = fixtures.operator();
        const id1 = await syncDb.seedSyncSource({ repo: 'acme/docs' });
        const id2 = await syncDb.seedSyncSource({ repo: 'acme/docs', branch: 'dev' });
        expect(await syncDb.readSyncSource(id1)).toMatchObject({
          id: id1,
          repo: 'acme/docs',
          branch: 'main',
          glob: '**/*.md',
          path_prefix: '',
        });
        expect(
          await sync.upsertRepoPage(sync.systemReader, {
            source: { id: id1, repo: 'acme/docs' },
            path: '/kept',
            originPath: 'docs/kept.md',
            blobSha: 'abc',
            title: 'Kept',
            level: 1,
            order: 0,
            body: 'kept body',
          }),
        ).toBe('applied');
        expect((await sync.listRepoPages(id1)).map((page) => page.path)).toEqual(['/kept']);
        expect(await pages.getPage(anon, '/kept')).toMatchObject({
          body_md: 'kept body',
          title: 'Kept',
          origin_path: 'docs/kept.md',
          level: 1,
        });
        expect([...(await sync.foreignPagePaths(['/kept', '/nope'], id2))].sort()).toEqual(['/kept']);
        expect(
          await sync.upsertRepoPage(sync.systemReader, {
            source: { id: id2, repo: 'acme/docs' },
            path: '/kept',
            originPath: 'docs/kept.md',
            blobSha: 'other',
            title: 'Other',
            level: 1,
            order: 0,
            body: 'other body',
          }),
        ).toBe('conflict');
        expect(await sync.listRepoPages(id2)).toEqual([]);
        expect((await pages.getPage(anon, '/kept'))?.body_md).toBe('kept body');
        expect((await sync.listSyncSources()).map((source) => source.id)).toEqual([id1, id2]);
        await sync.markSourceRun(id1);
        expect((await sync.listSyncSources()).map((source) => source.id)).toEqual([id2, id1]);
        await sync.saveCursor(id1, 'cursor-1');
        expect((await syncDb.readSyncSource(id1))?.cursor).toBe('cursor-1');
        await sync.completeSource(id1, 'sha-1');
        expect((await syncDb.readSyncSource(id1))?.last_applied_sha).toBe('sha-1');
        expect((await syncDb.readSyncSource(id1))?.cursor).toBeNull();

        const created = await sync.createPushSource(operator, { name: 'pushy', path_prefix: 'p/' });
        expect(created.rotated).toBe(false);
        expect(typeof created.id).toBe('number');
        expect(created.token.length).toBeGreaterThan(20);
        const duplicate = await rejection(sync.createPushSource(operator, { name: 'pushy', path_prefix: 'p/' }));
        expect(duplicate).toBeInstanceOf(sync.PushSourceConflict);
        expect(await sync.listPushSources()).toContainEqual({
          id: created.id,
          name: 'pushy',
          glob: '**/*.md',
          path_prefix: 'p/',
          revoked: false,
          allow_empty: false,
        });
        expect(await sync.pushSourceByToken(created.token)).toMatchObject({
          id: created.id,
          repo: 'pushy',
          glob: '**/*.md',
          path_prefix: 'p/',
          allow_empty: 0,
        });
        expect(await sync.revokePushSource(operator, created.id)).toBe(true);
        expect(await sync.revokePushSource(operator, created.id)).toBe(false);
        expect(await sync.listPushSources()).toContainEqual({
          id: created.id,
          name: 'pushy',
          glob: '**/*.md',
          path_prefix: 'p/',
          revoked: true,
          allow_empty: false,
        });
        const rotated = await sync.createPushSource(operator, { name: 'pushy', path_prefix: 'p/' });
        expect(rotated).toMatchObject({ id: created.id, rotated: true });
        expect(rotated.token).not.toBe(created.token);
        expect((await sync.pushSourceByToken(rotated.token))?.id).toBe(created.id);
        expect(await sync.pushSourceByToken(created.token)).toBeNull();
        const actions = (await audit.listAudit(operator, 100)).map((row) => row.action);
        expect(actions).toContain('sync_source_create');
        expect(actions).toContain('sync_source_revoke');
        expect(actions).toContain('sync_source_rotate');
        expect((await prepare(db)('PRAGMA foreign_key_check').all()).results).toEqual([]);
      }));
  });
}
