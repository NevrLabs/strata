/**
 * R1 — the registry schema's contracts (design v0.8 §4.1, §4.3; K12):
 * every table, index and trigger present, foreign keys enforced, each CHECK
 * enumeration refuses a bad value, the UNIQUE constraints hold, and
 * `registry_audit` and `maintenance` refuse the writes the triggers forbid.
 */
import { describe, expect, it } from 'vitest';

import { execute, failure, one, rows } from './helpers';

async function fixtureSite(slug: string): Promise<number> {
  let row = await one<{ id: number }>(`SELECT id FROM sites WHERE slug = ?`, slug);
  if (!row) {
    await execute(`INSERT INTO sites (slug, name, runtime) VALUES (?, 'Fixture', 'bun')`, slug);
    row = await one<{ id: number }>(`SELECT id FROM sites WHERE slug = ?`, slug);
  }
  if (!row) throw new Error('fixture site missing');
  return row.id;
}

describe('registry migration 0001', () => {
  it('creates the ten tables, the nine named indexes and the seven triggers; foreign_key_check is empty', async () => {
    const tables = (
      await rows<{ name: string }>(
        `SELECT name FROM sqlite_master WHERE type = 'table'
         AND name NOT LIKE 'sqlite_%'
         AND name NOT IN ('strata_migrations', 'd1_migrations') ORDER BY name`,
      )
    ).map((row) => row.name);
    expect(tables).toEqual([
      'builds',
      'cli_codes',
      'deploys',
      'maintenance',
      'operators',
      'projects',
      'provision_attempts',
      'registry_audit',
      'secrets',
      'sessions',
      'site_lease',
      'sites',
      'sources',
    ]);

    const indexes = (
      await rows<{ name: string }>(`SELECT name FROM sqlite_master WHERE type = 'index'`)
    ).map((row) => row.name);
    for (const name of [
      'builds_site_state',
      'deploys_site',
      'sources_project',
      'secrets_site',
      'secrets_project',
      'projects_site',
      'registry_audit_at',
      'secrets_one_per_site',
      'secrets_one_pull_per_project',
      'sessions_expiry',
    ]) {
      expect(indexes).toContain(name);
    }
    const sourceIndexes = await rows<{ name: string; unique: number }>(`PRAGMA index_list('sources')`);
    expect(sourceIndexes.find((index) => index.name === 'sources_project')?.unique).toBe(1);
    const secretIndexes = await rows<{ name: string; unique: number }>(`PRAGMA index_list('secrets')`);
    expect(secretIndexes.find((index) => index.name === 'secrets_one_per_site')?.unique).toBe(1);
    expect(secretIndexes.find((index) => index.name === 'secrets_one_pull_per_project')?.unique).toBe(1);

    const triggers = (
      await rows<{ name: string }>(
        `SELECT name FROM sqlite_master WHERE type = 'trigger' ORDER BY name`,
      )
    ).map((row) => row.name);
    expect(triggers).toEqual([
      'maintenance_no_delete',
      'maintenance_no_update',
      'registry_audit_no_delete',
      'registry_audit_no_replace',
      'registry_audit_no_update',
      'registry_projects_no_overlap_insert',
      'registry_projects_no_overlap_update',
    ]);

    expect(await rows(`PRAGMA foreign_key_check`)).toEqual([]);
    expect(await rows(`SELECT id, purging FROM maintenance`)).toEqual([{ id: 1, purging: 0 }]);
  });

  it('refuses one bad value per CHECK enumeration', async () => {
    const siteId = await fixtureSite('check-site');
    const cases: { name: string; sql: string; args?: unknown[] }[] = [
      { name: 'sites.runtime', sql: `INSERT INTO sites (slug, name, runtime) VALUES ('bad-runtime', 'B', 'deno')` },
      { name: 'sites.target', sql: `INSERT INTO sites (slug, name, runtime, target) VALUES ('bad-target', 'B', 'bun', 'vercel')` },
      { name: 'sites.home', sql: `INSERT INTO sites (slug, name, runtime, home) VALUES ('bad-home', 'B', 'bun', 'wiki')` },
      { name: 'sites.restricted_mode', sql: `INSERT INTO sites (slug, name, runtime, restricted_mode) VALUES ('bad-mode', 'B', 'bun', 'public')` },
      { name: 'projects.source_kind', sql: `INSERT INTO projects (site_id, slug, source_kind) VALUES (?, 'p-bad', 'ftp')`, args: [siteId] },
      { name: 'builds.kind', sql: `INSERT INTO builds (site_id, kind, trigger, mode) VALUES (?, 'compile', 'push', 'static')`, args: [siteId] },
      { name: 'builds.trigger', sql: `INSERT INTO builds (site_id, kind, trigger, mode) VALUES (?, 'site', 'cron', 'static')`, args: [siteId] },
      { name: 'builds.state', sql: `INSERT INTO builds (site_id, kind, trigger, mode, state) VALUES (?, 'site', 'push', 'static', 'paused')`, args: [siteId] },
      { name: 'builds.runner', sql: `INSERT INTO builds (site_id, kind, trigger, mode, runner) VALUES (?, 'site', 'push', 'static', 'runner-x')`, args: [siteId] },
      { name: 'builds.mode', sql: `INSERT INTO builds (site_id, kind, trigger, mode) VALUES (?, 'site', 'push', 'hybrid')`, args: [siteId] },
      { name: 'deploys.kind', sql: `INSERT INTO deploys (site_id, kind, state) VALUES (?, 'rollback', 'pending')`, args: [siteId] },
      { name: 'deploys.state', sql: `INSERT INTO deploys (site_id, kind, state) VALUES (?, 'deploy', 'switching-off')`, args: [siteId] },
      { name: 'secrets.kind', sql: `INSERT INTO secrets (site_id, kind, name, ciphertext) VALUES (?, 'session', 's', 'v1:a:b')`, args: [siteId] },
    ];
    for (const testCase of cases) {
      let error: Error | null = null;
      try {
        await execute(testCase.sql, ...(testCase.args ?? []));
      } catch (caught) {
        error = caught instanceof Error ? caught : new Error(String(caught));
      }
      expect(`${testCase.name}: ${error ? 'refused' : 'ACCEPTED'}`).toBe(`${testCase.name}: refused`);
      expect(`${testCase.name}: ${error?.message ?? ''}`).toMatch(/CHECK constraint failed/i);
    }
  });

  it('G1: the schema refuses a github_pull secret without a project and accepts a github_write without one', async () => {
    const siteId = await fixtureSite('pull-project-check');
    const refused = await failure(
      execute(
        `INSERT INTO secrets (site_id, project_id, kind, name, ciphertext) VALUES (?, NULL, 'github_pull', 'no-project', 'v1:a:b')`,
        siteId,
      ),
    );
    expect(refused.message).toMatch(/CHECK constraint failed/i);
    await execute(
      `INSERT INTO secrets (site_id, project_id, kind, name, ciphertext) VALUES (?, NULL, 'github_write', 'site-write', 'v1:a:b')`,
      siteId,
    );
    const stored = await one<{ kind: string; project_id: number | null }>(
      `SELECT kind, project_id FROM secrets WHERE site_id = ? AND name = 'site-write'`,
      siteId,
    );
    expect(stored).toEqual({ kind: 'github_write', project_id: null });
  });

  it('refuses duplicate site slugs and duplicate project slugs within one site, allowing the same slug on another site', async () => {
    const siteA = await fixtureSite('unique-a');
    const siteB = await fixtureSite('unique-b');

    await execute(`INSERT INTO projects (site_id, slug, source_kind) VALUES (?, 'docs', 'github_pull')`, siteA);
    await execute(`INSERT INTO projects (site_id, slug, source_kind) VALUES (?, 'docs', 'github_pull')`, siteB);
    const duplicateProject = await failure(
      execute(`INSERT INTO projects (site_id, slug, source_kind) VALUES (?, 'docs', 'github_pull')`, siteA),
    );
    expect(duplicateProject.message).toMatch(/UNIQUE constraint failed/i);

    const duplicateSite = await failure(
      execute(`INSERT INTO sites (slug, name, runtime) VALUES ('unique-a', 'Dup', 'bun')`),
    );
    expect(duplicateSite.message).toMatch(/UNIQUE constraint failed/i);
  });

  it('enforces foreign keys', async () => {
    const error = await failure(
      execute(`INSERT INTO projects (site_id, slug, source_kind) VALUES (999999, 'orphan', 'wysiwyg')`),
    );
    expect(error.message).toMatch(/FOREIGN KEY constraint failed/i);
  });

  it('K12: registry_audit refuses UPDATE and DELETE; maintenance refuses DELETE', async () => {
    await execute(`INSERT INTO registry_audit (action, status) VALUES ('trigger_probe', 'ok')`);

    const update = await failure(execute(`UPDATE registry_audit SET action = 'x'`));
    expect(update.message).toContain('registry_audit is append-only');

    const remove = await failure(execute(`DELETE FROM registry_audit`));
    expect(remove.message).toContain('registry_audit is append-only');

    const maintenance = await failure(execute(`DELETE FROM maintenance`));
    expect(maintenance.message).toContain('the maintenance row is permanent');

    const kept = await rows<{ action: string }>(
      `SELECT action FROM registry_audit WHERE action = 'trigger_probe'`,
    );
    expect(kept.length).toBe(1);
  });

  it('F5: the project prefix triggers refuse overlapping prefixes and allow the root and disjoint slugs', async () => {
    const siteA = await fixtureSite('overlap-a');
    const siteB = await fixtureSite('overlap-b');
    for (const slug of ['root', 'docs', 'api', 'doc']) {
      await execute(`INSERT INTO projects (site_id, slug, source_kind) VALUES (?, ?, 'upload')`, siteA, slug);
    }
    // The root is exempt from overlap, as it is at the site (N1's ROOT_SLUG).
    await execute(`INSERT INTO projects (site_id, slug, source_kind) VALUES (?, 'root/api', 'upload')`, siteA);
    const nested = await failure(
      execute(`INSERT INTO projects (site_id, slug, source_kind) VALUES (?, 'docs/api', 'upload')`, siteA),
    );
    expect(nested.message).toContain('project prefixes must not overlap');
    const trailing = await failure(
      execute(`INSERT INTO projects (site_id, slug, source_kind) VALUES (?, 'docs/', 'upload')`, siteA),
    );
    expect(trailing.message).toContain('project prefixes must not overlap');
    const rename = await failure(
      execute(`UPDATE projects SET slug = 'docs/api/v1' WHERE site_id = ? AND slug = 'api'`, siteA),
    );
    expect(rename.message).toContain('project prefixes must not overlap');

    await execute(`INSERT INTO projects (site_id, slug, source_kind) VALUES (?, 'docs/api', 'upload')`, siteB);
    const stored = await rows<{ slug: string }>(
      `SELECT slug FROM projects WHERE site_id = ? ORDER BY id`,
      siteA,
    );
    expect(stored.map((row) => row.slug)).toEqual(['root', 'docs', 'api', 'doc', 'root/api']);
  });

  it('F10: one source per project (sources_project is unique)', async () => {
    const siteA = await fixtureSite('source-unique');
    await execute(`INSERT INTO projects (site_id, slug, source_kind) VALUES (?, 'docs', 'upload')`, siteA);
    const project = await one<{ id: number }>(
      `SELECT id FROM projects WHERE site_id = ? AND slug = 'docs'`,
      siteA,
    );
    if (!project) throw new Error('fixture project missing');
    await execute(
      `INSERT INTO sources (project_id, kind, repo, ref) VALUES (?, 'github_push', 'o/r', 'main')`,
      project.id,
    );
    const second = await failure(
      execute(
        `INSERT INTO sources (project_id, kind, repo, ref) VALUES (?, 'github_push', 'o/r2', 'main')`,
        project.id,
      ),
    );
    expect(second.message).toMatch(/UNIQUE constraint failed/i);
    expect(await rows(`SELECT id FROM sources WHERE project_id = ?`, project.id)).toHaveLength(1);
  });

  it('F17: maintenance is one fixed row and registry_audit refuses a duplicate explicit id', async () => {
    const second = await failure(execute(`INSERT INTO maintenance (id, purging) VALUES (2, 0)`));
    expect(second.message).toMatch(/CHECK constraint failed/i);
    const moved = await failure(execute(`UPDATE maintenance SET id = 2`));
    expect(moved.message).toContain('the maintenance row id is permanent');
    await execute(`INSERT INTO registry_audit (id, action, status) VALUES (424242, 'dup_probe', 'ok')`);
    const duplicate = await failure(
      execute(`INSERT INTO registry_audit (id, action, status) VALUES (424242, 'dup_probe', 'ok')`),
    );
    expect(duplicate.message).toContain('registry_audit is append-only');
  });
});

describe('registry migration 0003 — operator sessions and CLI codes (R2, D2, D4)', () => {
  it('creates sessions with the site table columns (0001_init.sql + 0007_session_name.sql) and cli_codes; foreign_key_check is empty', async () => {
    const columns = (await rows<{ name: string }>(`PRAGMA table_info('sessions')`)).map((row) => row.name);
    expect(columns).toEqual([
      'id_hash',
      'sub',
      'clearance',
      'perms_json',
      'refresh_enc',
      'id_token_enc',
      'access_exp',
      'refresh_lock_until',
      'expires_at',
      'name',
    ]);
    const codeColumns = await rows<{ name: string; pk: number; notnull: number }>(`PRAGMA table_info('cli_codes')`);
    expect(codeColumns.map((row) => row.name)).toEqual([
      'code_hash',
      'challenge',
      'session_id_hash',
      'sub',
      'perms_json',
      'expires_at',
    ]);
    expect(codeColumns.find((row) => row.name === 'code_hash')?.pk).toBe(1);
    expect(await rows(`PRAGMA foreign_key_check`)).toEqual([]);
  });

  it('sessions takes a row in the site store column list and refuses a duplicate id_hash', async () => {
    await execute(
      `INSERT INTO sessions (id_hash, sub, clearance, perms_json, refresh_enc, id_token_enc, access_exp, refresh_lock_until, expires_at, name)
       VALUES ('m3-hash-1', 'op-1', 1, '[]', NULL, NULL, 100, NULL, 200, 'Op One')`,
    );
    const duplicate = await failure(
      execute(
        `INSERT INTO sessions (id_hash, sub, clearance, perms_json, refresh_enc, id_token_enc, access_exp, expires_at, name)
         VALUES ('m3-hash-1', 'op-2', 1, '[]', NULL, NULL, 100, 200, NULL)`,
      ),
    );
    expect(duplicate.message).toMatch(/UNIQUE constraint failed/i);
  });

  it('cli_codes is keyed by code_hash: one row per issued code', async () => {
    await execute(
      `INSERT INTO cli_codes (code_hash, challenge, session_id_hash, sub, perms_json, expires_at)
       VALUES ('m3-code-1', 'challenge-1', 'session-1', 'op-1', '["site:create"]', 100)`,
    );
    const duplicate = await failure(
      execute(
        `INSERT INTO cli_codes (code_hash, challenge, session_id_hash, sub, perms_json, expires_at)
         VALUES ('m3-code-1', 'challenge-2', 'session-2', 'op-2', '[]', 200)`,
      ),
    );
    expect(duplicate.message).toMatch(/UNIQUE constraint failed/i);
  });

  it('G3: sites_operator_token_sha256 is a unique index — one non-null hash per site, NULL hashes allowed', async () => {
    const index = await one<{ name: string; unique: number }>(
      `SELECT name, "unique" FROM pragma_index_list('sites') WHERE name = 'sites_operator_token_sha256'`,
    );
    expect(index).toMatchObject({ name: 'sites_operator_token_sha256', unique: 1 });
    const schema = await one<{ name: string }>(
      `SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'sites_operator_token_sha256'`,
    );
    expect(schema?.name).toBe('sites_operator_token_sha256');

    await execute(
      `INSERT INTO sites (slug, name, runtime, operator_token_sha256) VALUES ('tok-a', 'A', 'bun', 'shared-token-hash-0001')`,
    );
    const duplicate = await failure(
      execute(
        `INSERT INTO sites (slug, name, runtime, operator_token_sha256) VALUES ('tok-b', 'B', 'bun', 'shared-token-hash-0001')`,
      ),
    );
    expect(duplicate.message).toMatch(/UNIQUE constraint failed/i);

    await execute(`INSERT INTO sites (slug, name, runtime, operator_token_sha256) VALUES ('tok-null-a', 'NA', 'bun', NULL)`);
    await execute(`INSERT INTO sites (slug, name, runtime, operator_token_sha256) VALUES ('tok-null-b', 'NB', 'bun', NULL)`);
    const stored = await rows<{ slug: string }>(
      `SELECT slug FROM sites WHERE slug IN ('tok-a', 'tok-b', 'tok-null-a', 'tok-null-b') ORDER BY slug`,
    );
    expect(stored.map((row) => row.slug)).toEqual(['tok-a', 'tok-null-a', 'tok-null-b']);
  });
});

describe('registry migration 0002', () => {
  it('rebuilds site_lease keyed by site_id: the four columns without id, the sites foreign key, no autoindex, foreign_key_check empty, and a lease for a missing site refused', async () => {
    const columns = (await rows<{ name: string }>(`PRAGMA table_info('site_lease')`)).map(
      (row) => row.name,
    );
    expect(columns).toEqual(['site_id', 'holder', 'epoch', 'expires_at']);

    const foreignKeys = await rows<{ table: string; from: string; to: string }>(
      `PRAGMA foreign_key_list('site_lease')`,
    );
    expect(foreignKeys.map((row) => row.table)).toEqual(['sites']);
    expect(foreignKeys.map((row) => row.from)).toEqual(['site_id']);
    expect(foreignKeys.map((row) => row.to)).toEqual(['id']);

    const indexes = await rows<{ name: string }>(`PRAGMA index_list('site_lease')`);
    expect(indexes).toEqual([]);

    expect(await rows(`PRAGMA foreign_key_check`)).toEqual([]);

    const error = await failure(
      execute(`INSERT INTO site_lease (site_id, holder, epoch, expires_at) VALUES (999999, 'holder-x', 1, 0)`),
    );
    expect(error.message).toMatch(/FOREIGN KEY constraint failed/i);
    expect(await rows(`SELECT site_id FROM site_lease WHERE site_id = 999999`)).toEqual([]);
    expect(await rows(`PRAGMA foreign_key_check`)).toEqual([]);
  });
});
