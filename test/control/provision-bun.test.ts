/**
 * R3 — §3.2's Bun provisioning procedure (design v0.8 §3.2, §4.1, §4.3;
 * K12, K16): a failed migrate step leaves no `sites` row and no token hash,
 * with a failed receipt naming the step and an error category only; the success
 * path stores the hash, seals the site token and the OIDC client secret, writes
 * a receipt with ids and paths only, and never puts a secret in a row, receipt
 * or audit detail.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { sha256Hex } from '../../src/auth/cookies';
import {
  provisionBunSite,
  ProvisionBunError,
  type BunSitePort,
  type CreateSiteDatabaseOptions,
  type ProvisionBunInput,
} from '../../src/control/provision-bun';
import { registerProvisionedSite } from '../../src/store/registry/provision';
import { RegistryError, type Operator } from '../../src/store/registry/types';
import { countRows, registryExecute, registryRows } from './env';

const admin: Operator = { sub: 'op-r3', perms: ['site:create'] };
const OIDC_SECRET = 'oidc-client-secret-canary-0123456789';

class FakePort implements BunSitePort {
  readonly envs = new Map<number, string>();
  readonly units = new Map<number, string>();
  readonly routes = new Map<number, string>();
  readonly discarded: number[] = [];
  readonly created: number[] = [];
  readonly restrictedModes = new Map<number, string | undefined>();
  failDatabase = false;

  async createDirectory(_root: string, siteId: number): Promise<{ dir: string }> {
    return { dir: `/fake/sites/${siteId}` };
  }

  async createDatabase(
    root: string,
    siteId: number,
    options?: CreateSiteDatabaseOptions,
  ): Promise<{ path: string; dir: string }> {
    if (this.failDatabase) throw new Error('migrate failed with canary-in-message-0123456789');
    this.created.push(siteId);
    this.restrictedModes.set(siteId, options?.restrictedMode);
    const normalized = root.replace(/\/+$/, '');
    const dir = `${normalized}/sites/${siteId}`;
    return { path: `${dir}/db.sqlite`, dir };
  }
  async createFiles(_root: string, siteId: number): Promise<{ path: string }> {
    return { path: `/fake/sites/${siteId}/files` };
  }
  async writeEnv(_root: string, siteId: number, content: string): Promise<{ path: string }> {
    this.envs.set(siteId, content);
    return { path: `/fake/sites/${siteId}/env` };
  }
  async writeUnit(_root: string, siteId: number, content: string): Promise<{ path: string }> {
    this.units.set(siteId, content);
    return { path: `/fake/sites/${siteId}/strata-site.service` };
  }
  async writeRoute(_root: string, siteId: number, content: string): Promise<{ path: string }> {
    this.routes.set(siteId, content);
    return { path: `/fake/sites/${siteId}/route.conf` };
  }
  async discard(pathOrRoot: string, siteId?: number): Promise<void> {
    this.discarded.push(siteId ?? Number(basename(pathOrRoot)));
  }
}

const input = (slug: string): ProvisionBunInput => ({
  slug,
  name: `Site ${slug}`,
  domain: `${slug}.example.test`,
  listen: '127.0.0.1:4601',
  oidc: {
    issuer: 'https://idp.control.test',
    client_id: `${slug}-client`,
    client_secret: OIDC_SECRET,
    project_id: `${slug}-project`,
    agent_client_ids: 'agent-cli',
  },
});

/** A filesystem port on a real temp root: the procedure's ownership/discard paths. */
class FsPort implements BunSitePort {
  readonly discarded: number[] = [];
  readonly created: number[] = [];
  readonly envs = new Map<number, string>();
  readonly restrictedModes = new Map<number, string | undefined>();
  failDiscard = false;
  failUnitOnce = false;
  preExisting = false;
  gate: { arrive(): Promise<void> } | null = null;
  duringDiscard: (() => Promise<void>) | null = null;

  private dirOf(root: string, siteId: number): string {
    return join(resolve(root), 'sites', String(siteId));
  }

  async createDirectory(root: string, siteId: number): Promise<{ dir: string }> {
    if (this.gate) await this.gate.arrive();
    const sites = join(resolve(root), 'sites');
    if (!existsSync(sites)) {
      mkdirSync(sites, { mode: 0o700 });
      chmodSync(sites, 0o700);
    }
    const dir = this.dirOf(root, siteId);
    if (this.preExisting) {
      mkdirSync(dir, { mode: 0o700 });
      writeFileSync(join(dir, 'sentinel.txt'), 'keep', { mode: 0o600 });
    }
    // Exclusive, like the real port: a pre-existing tree is refused. The check
    // is explicit because the workerd test runtime's mkdirSync does not raise
    // on an existing path.
    if (existsSync(dir)) {
      throw Object.assign(new Error(`bun-site: refusing existing site directory ${dir}`), {
        code: 'EEXIST',
      });
    }
    mkdirSync(dir, { mode: 0o700 });
    chmodSync(dir, 0o700);
    return { dir };
  }

  async createDatabase(
    root: string,
    siteId: number,
    options?: CreateSiteDatabaseOptions,
  ): Promise<{ path: string; dir: string }> {
    const dir = this.dirOf(root, siteId);
    if (!existsSync(dir)) throw new Error(`bun-site: refusing missing site directory ${dir}`);
    this.created.push(siteId);
    this.restrictedModes.set(siteId, options?.restrictedMode);
    const dbPath = join(dir, 'db.sqlite');
    writeFileSync(dbPath, 'db-stub', { flag: 'wx', mode: 0o600 });
    return { path: dbPath, dir };
  }

  async createFiles(root: string, siteId: number): Promise<{ path: string }> {
    const dir = this.dirOf(root, siteId);
    if (!existsSync(dir)) throw new Error(`bun-site: refusing missing site directory ${dir}`);
    const files = join(dir, 'files');
    if (existsSync(files)) throw new Error(`bun-site: refusing existing files directory ${files}`);
    mkdirSync(files, { mode: 0o700 });
    return { path: files };
  }

  async writeEnv(root: string, siteId: number, content: string): Promise<{ path: string }> {
    const dir = this.dirOf(root, siteId);
    if (!existsSync(dir)) throw new Error(`bun-site: refusing missing site directory ${dir}`);
    this.envs.set(siteId, content);
    const path = join(dir, 'env');
    writeFileSync(path, content, { flag: 'wx', mode: 0o600 });
    return { path };
  }

  async writeUnit(root: string, siteId: number, content: string): Promise<{ path: string }> {
    if (this.failUnitOnce) {
      this.failUnitOnce = false;
      throw new Error('write unit failed');
    }
    const dir = this.dirOf(root, siteId);
    if (!existsSync(dir)) throw new Error(`bun-site: refusing missing site directory ${dir}`);
    const path = join(dir, 'strata-site.service');
    writeFileSync(path, content, { flag: 'wx', mode: 0o600 });
    return { path };
  }

  async writeRoute(root: string, siteId: number, content: string): Promise<{ path: string }> {
    const dir = this.dirOf(root, siteId);
    if (!existsSync(dir)) throw new Error(`bun-site: refusing missing site directory ${dir}`);
    const path = join(dir, 'route.conf');
    writeFileSync(path, content, { flag: 'wx', mode: 0o600 });
    return { path };
  }

  async discard(pathOrRoot: string, siteId?: number): Promise<void> {
    const id = siteId ?? Number(basename(pathOrRoot));
    this.discarded.push(id);
    if (this.duringDiscard) await this.duringDiscard();
    if (this.failDiscard) throw new Error('discard failed');
    const dir = siteId === undefined ? pathOrRoot : this.dirOf(pathOrRoot, siteId);
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  }
}

function tempRoot(prefix: string): string {
  const root = mkdtempSync(`/tmp/${prefix}`);
  chmodSync(root, 0o700);
  return root;
}

describe('Bun provisioning procedure (R3)', () => {
  it('a failed migrate step leaves no sites row and no token hash, and writes a failed receipt', async () => {
    const slug = `failed-${Date.now()}`;
    const sitesBefore = await countRows('sites');
    const port = new FakePort();
    port.failDatabase = true;

    let caught: unknown;
    try {
      await provisionBunSite(admin, input(slug), port, '/fake/data');
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ProvisionBunError);
    expect((caught as ProvisionBunError).step).toBe('database');
    expect((caught as ProvisionBunError).category).toBe('Error');

    expect(await countRows('sites')).toBe(sitesBefore);
    expect(await registryRows(`SELECT id FROM sites WHERE slug = ?`, slug)).toEqual([]);
    expect(port.envs.size).toBe(0);
    expect(port.discarded.length).toBe(1);

    const receipts = await registryRows<{ site_id: number; status: string; detail_json: string }>(
      `SELECT site_id, status, detail_json FROM registry_audit WHERE action = 'site_provision' ORDER BY id DESC LIMIT 1`,
    );
    expect(receipts.length).toBe(1);
    expect(receipts[0].status).toBe('failed');
    expect(receipts[0].site_id).toBe(port.discarded[0]);
    const detail = JSON.parse(receipts[0].detail_json) as Record<string, unknown>;
    expect(detail.step).toBe('database');
    expect(detail.error_category).toBe('Error');
    expect(receipts[0].detail_json).not.toContain('canary-in-message');
    expect(await registryRows(`SELECT id FROM secrets WHERE site_id = ?`, port.discarded[0])).toEqual([]);
  });

  it('stores the hash, seals the token and OIDC secret, and returns ids and paths only', async () => {
    const slug = `ok-${Date.now()}`;
    const port = new FakePort();
    const receipt = await provisionBunSite(admin, input(slug), port, '/fake/data');

    const env = port.envs.get(receipt.site_id) ?? '';
    const tokenLine = env.split('\n').find((line) => line.startsWith('OPERATOR_TOKEN='));
    const token = tokenLine ? tokenLine.slice('OPERATOR_TOKEN='.length) : '';
    expect(token.length).toBeGreaterThanOrEqual(32);
    expect(env).not.toContain('STRATA_REGISTRY_KEY');
    expect(env).toContain(`STRATA_SITE_ID=${receipt.site_id}`);
    expect(env).toContain(`SESSION_SECRET=`);
    expect(port.units.get(receipt.site_id)).toContain(`EnvironmentFile=/fake/data/sites/${receipt.site_id}/env`);
    expect(port.routes.get(receipt.site_id)).toContain(`${slug}.example.test`);

    const row = await registryRows<{ operator_token_sha256: string; provisioned_at: string; runtime: string }>(
      `SELECT operator_token_sha256, provisioned_at, runtime FROM sites WHERE slug = ?`,
      slug,
    );
    expect(row.length).toBe(1);
    expect(row[0].runtime).toBe('bun');
    expect(row[0].provisioned_at).toBeTruthy();
    expect(row[0].operator_token_sha256).toBe(await sha256Hex(token));

    const secrets = await registryRows<{ kind: string; ciphertext: string }>(
      `SELECT kind, ciphertext FROM secrets WHERE site_id = ? ORDER BY id`,
      receipt.site_id,
    );
    expect(secrets.map((secret) => secret.kind)).toEqual(['site_operator', 'oidc_client']);
    for (const secret of secrets) {
      expect(secret.ciphertext.startsWith('v1:')).toBe(true);
      expect(secret.ciphertext).not.toContain(token);
      expect(secret.ciphertext).not.toContain(OIDC_SECRET);
    }

    const serialized = JSON.stringify(receipt);
    expect(serialized).not.toContain(token);
    expect(serialized).not.toContain(OIDC_SECRET);
    expect(receipt.steps).toEqual([
      'database',
      'files',
      'sign-in',
      'operator-token',
      'runtime-secrets',
      'process',
      'domain',
      'register',
    ]);
    expect(port.discarded).toEqual([]);

    const audits = await registryRows<{ status: string; detail_json: string }>(
      `SELECT status, detail_json FROM registry_audit WHERE action = 'site_provision' AND site_id = ? AND status = 'ok' ORDER BY id`,
      receipt.site_id,
    );
    expect(audits.length).toBe(8);
    for (const audit of audits) {
      expect(audit.status).toBe('ok');
      expect(audit.detail_json).not.toContain(token);
      expect(audit.detail_json).not.toContain(OIDC_SECRET);
    }
  });

  it('H1: a pre-existing site directory with a sentinel survives a failed attempt', async () => {
    const root = tempRoot('strata-h1-sentinel-');
    try {
      // The tree already exists at the id this attempt claims (H1's case); the
      // port creates the sentinel tree on its exclusive mkdir, so the case does
      // not depend on predicting the next id.
      const port = new FsPort();
      port.preExisting = true;
      let caught: unknown;
      try {
        await provisionBunSite(admin, input(`sentinel-${Date.now()}`), port, root);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(ProvisionBunError);
      expect((caught as ProvisionBunError).step).toBe('database');
      const attempt = await registryRows<{ id: number; state: string; created_dir: number }>(
        `SELECT id, state, created_dir FROM provision_attempts ORDER BY id DESC LIMIT 1`,
      );
      expect(attempt.length).toBe(1);
      const dir = join(root, 'sites', String(attempt[0].id));
      expect(existsSync(join(dir, 'sentinel.txt'))).toBe(true);
      expect(readFileSync(join(dir, 'sentinel.txt'), 'utf8')).toBe('keep');
      expect(port.discarded).toEqual([]);
      expect(attempt[0].state).toBe('failed');
      expect(attempt[0].created_dir).toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('H1: two concurrent attempts never share an id and the loser never removes the winner tree', async () => {
    const root = tempRoot('strata-h1-race-');
    try {
      let arrived = 0;
      let release!: () => void;
      const gate = new Promise<void>((done) => {
        release = done;
      });
      const barrier = {
        arrive: async (): Promise<void> => {
          arrived += 1;
          if (arrived === 2) release();
          await gate;
        },
      };
      const portA = new FsPort();
      const portB = new FsPort();
      portA.gate = barrier;
      portB.gate = barrier;
      const stamp = Date.now();
      const settled = await Promise.allSettled([
        provisionBunSite(admin, input(`race-a-${stamp}`), portA, root),
        provisionBunSite(admin, input(`race-b-${stamp}`), portB, root),
      ]);
      expect(settled.map((result) => result.status)).toEqual(['fulfilled', 'fulfilled']);
      if (settled[0].status !== 'fulfilled' || settled[1].status !== 'fulfilled') return;
      const a = settled[0].value;
      const b = settled[1].value;
      expect(a.site_id).not.toBe(b.site_id);
      expect(existsSync(a.paths.db)).toBe(true);
      expect(existsSync(b.paths.db)).toBe(true);
      expect(portA.discarded).toEqual([]);
      expect(portB.discarded).toEqual([]);
      const rows = await registryRows<{ id: number }>(
        `SELECT id FROM sites WHERE id IN (?, ?) ORDER BY id`,
        a.site_id,
        b.site_id,
      );
      expect(rows.length).toBe(2);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('H1/H5: a late failure cleans only its own tree, reports a failed cleanup, and a retry carries a new trace_id', async () => {
    const root = tempRoot('strata-h1-late-');
    try {
      const slug = `late-${Date.now()}`;
      const port = new FsPort();
      port.failUnitOnce = true;
      port.failDiscard = true;
      let first: unknown;
      try {
        await provisionBunSite(admin, input(slug), port, root);
      } catch (error) {
        first = error;
      }
      expect(first).toBeInstanceOf(ProvisionBunError);
      expect((first as ProvisionBunError).step).toBe('cleanup');
      const failedId = port.created[port.created.length - 1];
      expect(failedId).toBeGreaterThan(0);

      const attempts = await registryRows<{ id: number; trace_id: string; state: string; created_dir: number }>(
        `SELECT id, trace_id, state, created_dir FROM provision_attempts WHERE id = ?`,
        failedId,
      );
      expect(attempts.length).toBe(1);
      // H1/B1: discard runs before retire; a failed discard leaves the row
      // claimed `cleaning` for the next reconcile rather than orphaning the tree.
      expect(attempts[0].state).toBe('cleaning');
      expect(attempts[0].created_dir).toBe(1);
      const failedTrace = attempts[0].trace_id;
      expect(failedTrace).toBeTruthy();

      const cleanupRows = await registryRows<{ detail_json: string; trace_id: string | null }>(
        `SELECT detail_json, trace_id FROM registry_audit
           WHERE action = 'site_provision' AND status = 'failed'
             AND json_extract(detail_json, '$.step') = 'cleanup' AND site_id = ?`,
        failedId,
      );
      expect(cleanupRows.length).toBe(1);
      expect(cleanupRows[0].trace_id).toBe(failedTrace);

      const retryPort = new FsPort();
      const retry = await provisionBunSite(admin, input(slug), retryPort, root);
      expect(retry.steps).toEqual([
        'database',
        'files',
        'sign-in',
        'operator-token',
        'runtime-secrets',
        'process',
        'domain',
        'register',
      ]);
      // Only this attempt's steps: the failed attempt's ok rows share neither site_id nor trace_id.
      const retryOk = await registryRows<{ trace_id: string | null; n: number }>(
        `SELECT trace_id, count(*) AS n FROM registry_audit
           WHERE action = 'site_provision' AND status = 'ok' AND site_id = ?
           GROUP BY trace_id`,
        retry.site_id,
      );
      expect(retryOk.length).toBe(1);
      expect(retryOk[0].trace_id).toBeTruthy();
      expect(retryOk[0].trace_id).not.toBe(failedTrace);
      expect(retryOk[0].n).toBe(8);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('H1: a restart after a crash mid-attempt reconciles the stale attempt', async () => {
    const root = tempRoot('strata-h1-restart-');
    try {
      const sites = join(root, 'sites');
      mkdirSync(sites, { mode: 0o700 });
      chmodSync(sites, 0o700);
      const dead = 900;
      const deadDir = join(sites, String(dead));
      mkdirSync(deadDir, { mode: 0o700 });
      chmodSync(deadDir, 0o700);
      writeFileSync(join(deadDir, 'env'), 'stale', { mode: 0o600 });
      await registryExecute(
        `INSERT INTO provision_attempts (id, trace_id, state, created_dir, data_ref, updated_at)
         VALUES (?, 'dead-trace', 'provisioning', 1, ?, datetime('now', '-1 hour'))`,
        dead,
        deadDir,
      );
      const foreign = 901;
      const foreignDir = join(sites, String(foreign));
      mkdirSync(foreignDir, { mode: 0o700 });
      chmodSync(foreignDir, 0o700);
      writeFileSync(join(foreignDir, 'sentinel.txt'), 'keep', { mode: 0o600 });
      await registryExecute(
        `INSERT INTO provision_attempts (id, trace_id, state, created_dir, data_ref, updated_at)
         VALUES (?, 'foreign-trace', 'provisioning', 0, ?, datetime('now', '-1 hour'))`,
        foreign,
        foreignDir,
      );

      const port = new FsPort();
      const receipt = await provisionBunSite(admin, input(`reconcile-${Date.now()}`), port, root);
      expect(receipt.site_id).toBeGreaterThan(dead);
      expect(existsSync(deadDir)).toBe(false);
      expect(existsSync(join(foreignDir, 'sentinel.txt'))).toBe(true);
      const rows = await registryRows<{ id: number; state: string }>(
        `SELECT id, state FROM provision_attempts WHERE id IN (?, ?) ORDER BY id`,
        dead,
        foreign,
      );
      expect(rows).toEqual([
        { id: dead, state: 'failed' },
        { id: foreign, state: 'provisioning' },
      ]);
      const unknown = await registryRows<{ detail_json: string }>(
        `SELECT detail_json FROM registry_audit
           WHERE action = 'site_provision' AND trace_id = 'foreign-trace'
             AND json_extract(detail_json, '$.step') = 'cleanup' AND status = 'failed'`,
      );
      expect(unknown.length).toBe(1);
      expect(JSON.parse(unknown[0].detail_json).outcome).toBe('unknown');
      const ok = await registryRows<{ state: string }>(
        `SELECT state FROM provision_attempts WHERE id = ?`,
        receipt.site_id,
      );
      expect(ok).toEqual([{ state: 'complete' }]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('H5/H10: an invalid env value is refused before any side effect, with one failed receipt', async () => {
    const shapes = [
      'line1\nline2',
      'ab\\cd',
      'ab"cd',
      ' leading',
      'trailing ',
      '"quoted"',
      'trail\\',
      "'single'",
    ];
    for (const [index, shape] of shapes.entries()) {
      const port = new FakePort();
      const base = input(`bad-${Date.now()}-${index}`);
      let caught: unknown;
      try {
        await provisionBunSite(admin, { ...base, oidc: { ...base.oidc, client_secret: shape } }, port, '/fake/data');
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(ProvisionBunError);
      expect((caught as ProvisionBunError).step).toBe('validate');
      expect(port.created).toEqual([]);
      const rows = await registryRows<{ detail_json: string; trace_id: string | null }>(
        `SELECT detail_json, trace_id FROM registry_audit
           WHERE action = 'site_provision' AND status = 'failed' ORDER BY id DESC LIMIT 1`,
      );
      expect(rows.length).toBe(1);
      expect(JSON.parse(rows[0].detail_json).step).toBe('validate');
      expect(rows[0].trace_id).toBeTruthy();
    }
  });

  it('H11: the selected restricted_mode reaches the port, hidden when omitted', async () => {
    const portTeaser = new FakePort();
    const base = input(`teaser-${Date.now()}`);
    const teaser = await provisionBunSite(admin, { ...base, restricted_mode: 'teaser' }, portTeaser, '/fake/data');
    expect(portTeaser.restrictedModes.get(teaser.site_id)).toBe('teaser');
    const portDefault = new FakePort();
    const omitted = await provisionBunSite(admin, input(`hidden-${Date.now()}`), portDefault, '/fake/data');
    expect(portDefault.restrictedModes.get(omitted.site_id)).toBe('hidden');
  });

  it('H9: a relative dataRoot yields a unit whose STRATA_DATA_DIR is the canonical site directory', async () => {
    const port = new FakePort();
    const relative = 'relative-data-root';
    const receipt = await provisionBunSite(admin, input(`rel-${Date.now()}`), port, relative);
    const canonicalDir = resolve(relative, 'sites', String(receipt.site_id));
    expect(port.units.get(receipt.site_id)).toContain(`Environment=STRATA_DATA_DIR=${canonicalDir}\n`);
    expect(receipt.paths.db).toContain(canonicalDir);
  });

  /**
   * B1: a stale attempt row (older than the 900 s window) with a tree it
   * recorded creating. The caller decides whether a `sites` row exists.
   */
  async function seedStaleAttempt(
    root: string,
    trace: string,
    options: { createdDir: boolean },
  ): Promise<{ id: number; dir: string }> {
    const next = await registryRows<{ n: number }>(
      `SELECT COALESCE(MAX(id), 0) + 1 AS n FROM (SELECT id FROM sites UNION ALL SELECT id FROM provision_attempts)`,
    );
    const id = Number(next[0].n);
    const sites = join(resolve(root), 'sites');
    if (!existsSync(sites)) mkdirSync(sites, { mode: 0o700 });
    const dir = join(sites, String(id));
    mkdirSync(dir, { mode: 0o700 });
    writeFileSync(join(dir, 'db.sqlite'), 'stub', { mode: 0o600 });
    writeFileSync(join(dir, 'env'), 'stub', { mode: 0o600 });
    await registryExecute(
      `INSERT INTO provision_attempts (id, trace_id, state, created_dir, data_ref, updated_at)
       VALUES (?, ?, 'provisioning', ?, ?, datetime('now', '-1 hour'))`,
      id,
      trace,
      options.createdDir ? 1 : 0,
      options.createdDir ? dir : null,
    );
    return { id, dir };
  }

  it('B1 A: a committed registration whose completion was lost survives the next provision; the attempt is complete', async () => {
    const root = tempRoot('strata-b1-a-');
    try {
      const port = new FsPort();
      const receipt = await provisionBunSite(admin, input(`b1-a-${Date.now()}`), port, root);
      // The lost completion write: the sites row is committed, the attempt row
      // is still `provisioning` and stale.
      await registryExecute(
        `UPDATE provision_attempts SET state = 'provisioning', updated_at = datetime('now', '-1 hour')
          WHERE trace_id = ?`,
        receipt.trace_id,
      );
      const port2 = new FsPort();
      const next = await provisionBunSite(admin, input(`b1-a-next-${Date.now()}`), port2, root);
      expect(next.site_id).toBeGreaterThan(receipt.site_id);
      // The registered site's database, files and env survive the next provision.
      expect(existsSync(receipt.paths.db)).toBe(true);
      expect(existsSync(receipt.paths.env)).toBe(true);
      expect(existsSync(receipt.paths.files)).toBe(true);
      expect(port2.discarded).not.toContain(receipt.site_id);
      const attempts = await registryRows<{ state: string }>(
        `SELECT state FROM provision_attempts WHERE trace_id = ?`,
        receipt.trace_id,
      );
      expect(attempts).toEqual([{ state: 'complete' }]);
      const cleanup = await registryRows<{ detail_json: string }>(
        `SELECT detail_json FROM registry_audit
           WHERE action = 'site_provision' AND trace_id = ?
             AND json_extract(detail_json, '$.step') = 'cleanup' ORDER BY id DESC LIMIT 1`,
        receipt.trace_id,
      );
      expect(cleanup.length).toBe(1);
      expect(JSON.parse(cleanup[0].detail_json).outcome).toBe('registered');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('B1 B: a slow attempt older than the threshold is not discarded and registers, completing in the same batch', async () => {
    const root = tempRoot('strata-b1-b-');
    try {
      const trace = `slow-${Date.now()}`;
      const { id, dir } = await seedStaleAttempt(root, trace, { createdDir: true });
      const slug = `slow-site-${Date.now()}`;
      const site = await registerProvisionedSite(admin, {
        id,
        trace_id: trace,
        slug,
        name: 'Slow site',
        domain: 'slow.example.test',
        db_ref: join(dir, 'db.sqlite'),
        files_ref: join(dir, 'files'),
        oidc_issuer: 'https://idp.control.test',
        oidc_client_ref: 'slow-client',
        oidc_client_secret: OIDC_SECRET,
        operator_token: 'slow-operator-token-0123456789abcdef',
      });
      expect(site.id).toBe(id);
      expect(existsSync(join(dir, 'db.sqlite'))).toBe(true);
      expect(existsSync(join(dir, 'env'))).toBe(true);
      const attempts = await registryRows<{ state: string }>(
        `SELECT state FROM provision_attempts WHERE trace_id = ?`,
        trace,
      );
      expect(attempts).toEqual([{ state: 'complete' }]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('B1: a slow attempt retired by the reconcile cannot register afterwards', async () => {
    const root = tempRoot('strata-b1-late-');
    try {
      const trace = `slow-late-${Date.now()}`;
      const { id, dir } = await seedStaleAttempt(root, trace, { createdDir: true });
      const port = new FsPort();
      const next = await provisionBunSite(admin, input(`b1-late-next-${Date.now()}`), port, root);
      expect(next.site_id).toBeGreaterThan(id);
      expect(port.discarded).toContain(id);
      expect(existsSync(dir)).toBe(false);
      const row = await registryRows<{ state: string }>(
        `SELECT state FROM provision_attempts WHERE trace_id = ?`,
        trace,
      );
      expect(row).toEqual([{ state: 'failed' }]);
      let caught: unknown;
      try {
        await registerProvisionedSite(admin, {
          id,
          trace_id: trace,
          slug: `slow-late-site-${Date.now()}`,
          name: 'Slow late',
          domain: 'slow-late.example.test',
          db_ref: join(dir, 'db.sqlite'),
          files_ref: join(dir, 'files'),
          oidc_issuer: 'https://idp.control.test',
          oidc_client_ref: 'slow-late-client',
          oidc_client_secret: OIDC_SECRET,
          operator_token: 'slow-late-operator-token-0123456789',
        });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(RegistryError);
      expect(await registryRows(`SELECT id FROM sites WHERE id = ?`, id)).toEqual([]);
      expect(await registryRows(`SELECT id FROM secrets WHERE site_id = ?`, id)).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('B1 2b (i): a registration attempted after the cleanup claim is refused and writes no sites row', async () => {
    const root = tempRoot('strata-b1-claim-');
    try {
      const trace = `claim-${Date.now()}`;
      const { id, dir } = await seedStaleAttempt(root, trace, { createdDir: true });
      const slug = `claim-site-${Date.now()}`;
      let registered = false;
      let registerError: unknown;
      const port = new FsPort();
      // The slow attempt tries to register while the reconcile is discarding
      // its tree: after the cleanup claim, before the row is retired.
      port.duringDiscard = async () => {
        try {
          await registerProvisionedSite(admin, {
            id,
            trace_id: trace,
            slug,
            name: 'Claim site',
            domain: 'claim.example.test',
            db_ref: join(dir, 'db.sqlite'),
            files_ref: join(dir, 'files'),
            oidc_issuer: 'https://idp.control.test',
            oidc_client_ref: 'claim-client',
            oidc_client_secret: OIDC_SECRET,
            operator_token: 'claim-operator-token-0123456789abcd',
          });
          registered = true;
        } catch (error) {
          registerError = error;
        }
      };
      const next = await provisionBunSite(admin, input(`b1-claim-next-${Date.now()}`), port, root);
      expect(next.site_id).toBeGreaterThan(id);
      expect(registered).toBe(false);
      expect(registerError).toBeInstanceOf(RegistryError);
      expect(await registryRows(`SELECT id FROM sites WHERE id = ?`, id)).toEqual([]);
      expect(await registryRows(`SELECT id FROM secrets WHERE site_id = ?`, id)).toEqual([]);
      const row = await registryRows<{ state: string }>(
        `SELECT state FROM provision_attempts WHERE trace_id = ?`,
        trace,
      );
      expect(row).toEqual([{ state: 'failed' }]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('B1 2b (ii): a failed discard leaves cleaning, refuses registration, and the next reconcile retries it', async () => {
    const root = tempRoot('strata-b1-retry-');
    try {
      const trace = `retry-${Date.now()}`;
      const { id, dir } = await seedStaleAttempt(root, trace, { createdDir: true });
      const port = new FsPort();
      port.failDiscard = true;
      const next = await provisionBunSite(admin, input(`b1-retry-next-${Date.now()}`), port, root);
      expect(next.site_id).toBeGreaterThan(id);
      expect(existsSync(dir)).toBe(true);
      const row = await registryRows<{ state: string }>(
        `SELECT state FROM provision_attempts WHERE trace_id = ?`,
        trace,
      );
      expect(row).toEqual([{ state: 'cleaning' }]);
      // While cleaning, the slow attempt's registration is refused.
      let caught: unknown;
      try {
        await registerProvisionedSite(admin, {
          id,
          trace_id: trace,
          slug: `retry-site-${Date.now()}`,
          name: 'Retry site',
          domain: 'retry.example.test',
          db_ref: join(dir, 'db.sqlite'),
          files_ref: join(dir, 'files'),
          oidc_issuer: 'https://idp.control.test',
          oidc_client_ref: 'retry-client',
          oidc_client_secret: OIDC_SECRET,
          operator_token: 'retry-operator-token-0123456789abcd',
        });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(RegistryError);
      expect(await registryRows(`SELECT id FROM sites WHERE id = ?`, id)).toEqual([]);
      // The next reconcile retries the discard and retires the row.
      const retryPort = new FsPort();
      const retry = await provisionBunSite(admin, input(`b1-retry-again-${Date.now()}`), retryPort, root);
      expect(retry.site_id).toBeGreaterThan(next.site_id);
      expect(retryPort.discarded).toContain(id);
      expect(existsSync(dir)).toBe(false);
      const after = await registryRows<{ state: string }>(
        `SELECT state FROM provision_attempts WHERE trace_id = ?`,
        trace,
      );
      expect(after).toEqual([{ state: 'failed' }]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
