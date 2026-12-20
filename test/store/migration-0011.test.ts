import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

import { projectOfPathSql } from '../../src/store/projects';

/**
 * R1 fix 2: `0011_projects.sql` on a populated pre-0011 database, under vitest's
 * D1 and the Bun facade alike. The harness binding `MIGRATION_DB` is a fresh
 * database (vitest.config.ts; test/bun/db.test.ts preload) and the migration SQL
 * comes from `TEST_MIGRATIONS`. No production code writes either one.
 */
interface MigrationShape {
  name: string;
  queries: string[];
}

interface Prepared {
  bind(...args: unknown[]): Prepared;
  all<T>(): Promise<{ results: T[] }>;
  first<T>(): Promise<T | null>;
  run(): Promise<unknown>;
}

interface RawSqlite {
  run(sql: string): unknown;
  transaction<T>(fn: () => T): () => T;
}

interface MigrationDb {
  prepare(sql: string): Prepared;
  batch(statements: Prepared[]): Promise<unknown>;
  raw?: RawSqlite;
}

const testEnv = env as unknown as { MIGRATION_DB: MigrationDb; TEST_MIGRATIONS: MigrationShape[] };
const db = testEnv.MIGRATION_DB;
const migrations = testEnv.TEST_MIGRATIONS;
const PRE0011 = migrations.filter((migration) => migration.name < '0011_projects.sql');
const FROM0011 = migrations.filter((migration) => migration.name >= '0011_projects.sql');

const statement = (sql: string, args: readonly unknown[] = []): Prepared =>
  args.length > 0 ? db.prepare(sql).bind(...args) : db.prepare(sql);

const run = async (sql: string, ...args: unknown[]): Promise<void> => {
  await statement(sql, args).run();
};

const all = async <T>(sql: string, ...args: unknown[]): Promise<T[]> =>
  (await statement(sql, args).all<T>()).results;

const first = async <T>(sql: string, ...args: unknown[]): Promise<T | null> =>
  statement(sql, args).first<T>();

const failure = async (promise: Promise<unknown>): Promise<Error> => {
  try {
    await promise;
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
  throw new Error('expected rejection');
};

const TABLES = [
  'withdrawals',
  'attachments',
  'revisions',
  'pages',
  'audit',
  'sessions',
  'sync_sources',
  'projects',
  'site',
  'maintenance',
  'strata_migrations',
];

async function resetDb(): Promise<void> {
  for (const table of TABLES) await db.prepare(`DROP TABLE IF EXISTS ${table}`).run();
}

async function runMigration(migration: MigrationShape): Promise<void> {
  const raw = db.raw;
  if (raw && typeof raw.run === 'function' && typeof raw.transaction === 'function') {
    raw.transaction(() => {
      raw.run(migration.queries.join('\n'));
    })();
    return;
  }
  const statements = migration.queries.filter((sql) => sql.trim() !== '').map((sql) => db.prepare(sql));
  await db.batch(statements);
}

async function freshPre0011(seed: () => Promise<void>): Promise<void> {
  await resetDb();
  for (const migration of PRE0011) await runMigration(migration);
  await seed();
}

async function applyFrom0011(): Promise<void> {
  for (const migration of FROM0011) await runMigration(migration);
}

const before = [
  [1, 'root', 'wysiwyg'],
  [2, 'docs', 'github_push'],
];

async function seedPopulated(): Promise<void> {
  await run(
    `INSERT INTO sync_sources (id, repo, branch, glob, path_prefix, last_run_seq, push_token_hash, allow_empty)
     VALUES (10, 'push-docs', NULL, '**/*.md', 'docs/', 0, 'hash-push-docs', 0)`,
  );
  await run(
    `INSERT INTO sync_sources (id, repo, branch, glob, path_prefix, last_run_seq, push_token_hash, allow_empty)
     VALUES (11, 'push-root', NULL, '**/*.md', '', 0, 'hash-push-root', 0)`,
  );
  await run(
    `INSERT INTO sync_sources (id, repo, branch, glob, path_prefix, last_run_seq, allow_empty)
     VALUES (12, 'acme/handbook', 'main', '**/*.md', 'Getting Started/', 0, 0)`,
  );
  await run(
    `INSERT INTO sync_sources (id, repo, branch, glob, path_prefix, last_run_seq, allow_empty)
     VALUES (13, 'acme/other', 'main', '**/*.md', 'docs/', 0, 0)`,
  );

  await run(
    `INSERT INTO pages (id, path, title, "order", status, source, sync_source_id, origin_repo, origin_path, origin_blob_sha, head_revision_id, published_revision_id)
     VALUES (10, '/about', 'About', 0, 'published', 'repo', 11, 'push-root', 'about.md', 'sha-about', 100, 100)`,
  );
  await run(
    `INSERT INTO pages (id, path, title, "order", status, source, sync_source_id, origin_repo, origin_path, origin_blob_sha, head_revision_id, published_revision_id)
     VALUES (11, '/docs/intro', 'Docs Intro', 1, 'published', 'repo', 10, 'push-docs', 'docs/intro.md', 'sha-intro', 105, 101)`,
  );
  await run(
    `INSERT INTO pages (id, path, title, "order", status, source, sync_source_id, origin_repo, origin_path, origin_blob_sha, head_revision_id, published_revision_id)
     VALUES (12, '/docs/deep/nested', 'Docs Nested', 2, 'published', 'repo', 10, 'push-docs', 'docs/deep/nested.md', 'sha-nested', 102, 102)`,
  );
  await run(
    `INSERT INTO pages (id, path, title, "order", status, source, sync_source_id, origin_repo, origin_path, origin_blob_sha, head_revision_id, published_revision_id)
     VALUES (13, '/install', 'Install', 3, 'published', 'repo', 12, 'acme/handbook', 'Getting Started/install.md', 'sha-install', 103, 103)`,
  );
  await run(
    `INSERT INTO pages (id, path, title, "order", status, source, sync_source_id, origin_repo, origin_path, origin_blob_sha, head_revision_id, published_revision_id)
     VALUES (14, '/from-pull', 'From pull', 4, 'draft', 'repo', 13, 'acme/other', 'docs/from-pull.md', 'sha-pull', 104, NULL)`,
  );

  await run(
    `INSERT INTO revisions (id, page_id, base_revision_id, body_md, title, level, author_sub, author_name)
     VALUES (100, 10, NULL, 'about body', 'About', 1, 'system', 'Strata')`,
  );
  await run(
    `INSERT INTO revisions (id, page_id, base_revision_id, body_md, title, level, author_sub, author_name)
     VALUES (101, 11, NULL, 'intro body', 'Docs Intro', 1, 'system', 'Strata')`,
  );
  await run(
    `INSERT INTO revisions (id, page_id, base_revision_id, body_md, title, level, author_sub, author_name)
     VALUES (105, 11, 101, 'intro body 2', 'Docs Intro', 1, 'system', 'Strata')`,
  );
  await run(
    `INSERT INTO revisions (id, page_id, base_revision_id, body_md, title, level, author_sub, author_name)
     VALUES (102, 12, NULL, 'nested body', 'Docs Nested', 1, 'system', 'Strata')`,
  );
  await run(
    `INSERT INTO revisions (id, page_id, base_revision_id, body_md, title, level, author_sub, author_name)
     VALUES (103, 13, NULL, 'install body', 'Install', 1, 'system', 'Strata')`,
  );
  await run(
    `INSERT INTO revisions (id, page_id, base_revision_id, body_md, title, level, author_sub, author_name)
     VALUES (104, 14, NULL, 'pull body', 'From pull', 1, 'system', 'Strata')`,
  );

  await run(
    `INSERT INTO attachments (id, page_id, r2_key, sniffed_type, bytes, sha256, level)
     VALUES (500, 11, 'docs/intro/img.png', 'image/png', 4, 'sha-500', 1)`,
  );
  await run(
    `INSERT INTO attachments (id, page_id, r2_key, sniffed_type, bytes, sha256, level)
     VALUES (501, 13, 'install/img.png', 'image/png', 4, 'sha-501', 1)`,
  );

  await run(
    `INSERT INTO audit (id, actor_sub, action, page_id, revision_id, from_level, to_level, detail_json)
     VALUES (900, 'operator', 'operator_import', 11, 101, NULL, 1, '{"path":"/docs/intro"}')`,
  );
  await run(
    `INSERT INTO audit (id, actor_sub, action, page_id, revision_id, from_level, to_level, detail_json)
     VALUES (901, 'operator', 'sync_source_create', NULL, NULL, NULL, NULL, '{"repo":"push-docs"}')`,
  );
  await run(
    `INSERT INTO audit (id, actor_sub, action, page_id, revision_id, from_level, to_level, detail_json)
     VALUES (902, 'reader', 'read', 12, 102, NULL, 1, '{"kind":"user"}')`,
  );
}

const expectNothingChanged = async (): Promise<void> => {
  const created = await all<{ name: string }>(
    `SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('projects', 'site', 'maintenance', 'withdrawals') ORDER BY name`,
  );
  expect(created).toEqual([]);
  expect(await first<{ n: number }>(`SELECT count(*) AS n FROM pages`)).toEqual({ n: 1 });
  expect((await all(`SELECT id, path, title FROM pages ORDER BY id`)).length).toBe(1);
  expect(await all(`PRAGMA foreign_key_check`)).toEqual([]);
};

describe('migration 0011 on a populated database (R1 fix 1, 2, 7)', () => {
  it('stamps pages, revisions, attachments, audit and sources; pull sources are root; ids and counts survive', async () => {
    await freshPre0011(seedPopulated);
    expect(FROM0011.map((migration) => migration.name)).toContain('0011_projects.sql');
    await applyFrom0011();

    expect(await all(`SELECT id, slug, source_kind FROM projects ORDER BY id`)).toEqual(
      before.map(([id, slug, source_kind]) => ({ id, slug, source_kind })),
    );
    expect(await first<{ id: number }>(`SELECT id FROM projects WHERE slug = 'docs'`)).toEqual({ id: 2 });

    expect(
      await all(
        `SELECT id, project_id, repo, branch, path_prefix FROM sync_sources ORDER BY id`,
      ),
    ).toEqual([
      { id: 10, project_id: 2, repo: 'push-docs', branch: null, path_prefix: 'docs/' },
      { id: 11, project_id: 1, repo: 'push-root', branch: null, path_prefix: '' },
      { id: 12, project_id: 1, repo: 'acme/handbook', branch: 'main', path_prefix: 'Getting Started/' },
      { id: 13, project_id: 1, repo: 'acme/other', branch: 'main', path_prefix: 'docs/' },
    ]);

    expect(await all(`SELECT id, project_id, path FROM pages ORDER BY id`)).toEqual([
      { id: 1, project_id: 1, path: '/' },
      { id: 10, project_id: 1, path: '/about' },
      { id: 11, project_id: 2, path: '/docs/intro' },
      { id: 12, project_id: 2, path: '/docs/deep/nested' },
      { id: 13, project_id: 1, path: '/install' },
      { id: 14, project_id: 1, path: '/from-pull' },
    ]);

    // The invariant's own measure: after the stamping no page sits under a
    // project its path does not name (the rule 0011's pages_owner_* enforce).
    expect(await all(`SELECT count(*) AS n FROM pages p WHERE p.project_id IS NOT (${projectOfPathSql('p')})`)).toEqual([
      { n: 0 },
    ]);

    expect(await all(`SELECT id, project_id, page_id FROM revisions ORDER BY id`)).toEqual([
      { id: 1, project_id: 1, page_id: 1 },
      { id: 100, project_id: 1, page_id: 10 },
      { id: 101, project_id: 2, page_id: 11 },
      { id: 102, project_id: 2, page_id: 12 },
      { id: 103, project_id: 1, page_id: 13 },
      { id: 104, project_id: 1, page_id: 14 },
      { id: 105, project_id: 2, page_id: 11 },
    ]);

    expect(await all(`SELECT id, project_id, page_id FROM attachments ORDER BY id`)).toEqual([
      { id: 500, project_id: 2, page_id: 11 },
      { id: 501, project_id: 1, page_id: 13 },
    ]);

    expect(await all(`SELECT id, project_id, page_id FROM audit ORDER BY id`)).toEqual([
      { id: 900, project_id: 2, page_id: 11 },
      { id: 901, project_id: null, page_id: null },
      { id: 902, project_id: 2, page_id: 12 },
    ]);

    expect(await all(`PRAGMA foreign_key_check`)).toEqual([]);

    const indexNames = (
      await all<{ name: string }>(`SELECT name FROM sqlite_master WHERE type = 'index'`)
    ).map((row) => row.name);
    for (const name of [
      'pages_published',
      'pages_path',
      'revisions_page',
      'attachments_page',
      'sync_sources_pull',
      'sync_sources_push_token',
      'sync_sources_push_token_hash',
      'sync_sources_push_live',
    ]) {
      expect(indexNames).toContain(name);
    }
    const columnsOf = async (name: string): Promise<string[]> =>
      (await all<{ name: string }>(`PRAGMA index_info('${name}')`)).map((row) => row.name);
    expect(await columnsOf('pages_published')).toEqual(['project_id', 'status', 'published_revision_id']);
    expect(await columnsOf('pages_path')).toEqual(['path']);
    expect(await columnsOf('revisions_page')).toEqual(['project_id', 'page_id', 'id']);
    expect(await columnsOf('attachments_page')).toEqual(['project_id', 'page_id']);
    expect(await columnsOf('sync_sources_pull')).toEqual(['project_id', 'repo', 'branch', 'path_prefix']);
    expect(await columnsOf('sync_sources_push_token')).toEqual(['project_id', 'push_token_hash']);
    expect(await columnsOf('sync_sources_push_token_hash')).toEqual(['push_token_hash']);
    expect(await columnsOf('sync_sources_push_live')).toEqual(['project_id', 'repo', 'path_prefix']);

    // The hash is unique across projects: the same token cannot live in two projects.
    const duplicate = await failure(
      run(
        `INSERT INTO sync_sources (project_id, repo, branch, glob, path_prefix, push_token_hash)
         VALUES (1, 'dup-hash', NULL, '**/*.md', '', 'hash-push-docs')`,
      ),
    );
    expect(duplicate.message).toMatch(/UNIQUE constraint failed/i);
  });

  it('preflight refuses two push sources with the same prefix and changes nothing', async () => {
    await freshPre0011(async () => {
      await run(`INSERT INTO sync_sources (id, repo, branch, path_prefix) VALUES (1, 'a', NULL, 'dup/')`);
      await run(`INSERT INTO sync_sources (id, repo, branch, path_prefix) VALUES (2, 'b', NULL, 'dup')`);
    });
    const error = await failure(applyFrom0011());
    expect(error.message).toMatch(/0011 preflight: two push sources share a path_prefix/);
    await expectNothingChanged();
    expect(await all(`SELECT id, repo, path_prefix FROM sync_sources ORDER BY id`)).toEqual([
      { id: 1, repo: 'a', path_prefix: 'dup/' },
      { id: 2, repo: 'b', path_prefix: 'dup' },
    ]);
  });

  it('preflight refuses overlapping push prefixes and changes nothing', async () => {
    await freshPre0011(async () => {
      await run(`INSERT INTO sync_sources (id, repo, branch, path_prefix) VALUES (1, 'a', NULL, 'docs/')`);
      await run(`INSERT INTO sync_sources (id, repo, branch, path_prefix) VALUES (2, 'b', NULL, 'docs/sub/')`);
    });
    const error = await failure(applyFrom0011());
    expect(error.message).toMatch(/0011 preflight: one push source path_prefix is a path-segment prefix of another/);
    await expectNothingChanged();
  });

  it('preflight refuses a bad or reserved slug from a push prefix and changes nothing', async () => {
    for (const prefix of ['a//b/', 'a/./b/', 'a/../', '-bad/', 'root/']) {
      await freshPre0011(async () => {
        await run(
          `INSERT INTO sync_sources (id, repo, branch, path_prefix) VALUES (1, 'bad-slug', NULL, ?)`,
          prefix,
        );
      });
      const error = await failure(applyFrom0011());
      // The message is a string literal (an expression there needs SQLite
      // 3.47.0, and D1's version cannot be read): the WHEN clause names the rows.
      expect(error.message).toMatch(/0011 preflight: a push source path_prefix yields a refused project slug/);
      await expectNothingChanged();
    }
  });
});
