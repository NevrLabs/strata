/**
 * R3 — §3.2's Bun provisioning procedure (design v0.8 §3.2, §4.1, §4.3;
 * K12, K16): a failed migrate step leaves no `sites` row and no token hash,
 * with a failed receipt naming the step and an error category only; the success
 * path stores the hash, seals the site token and the OIDC client secret, writes
 * a receipt with ids and paths only, and never puts a secret in a row, receipt
 * or audit detail.
 */
import { describe, expect, it } from 'vitest';

import { sha256Hex } from '../../src/auth/cookies';
import {
  provisionBunSite,
  ProvisionBunError,
  type BunSitePort,
  type ProvisionBunInput,
} from '../../src/control/provision-bun';
import type { Operator } from '../../src/store/registry/types';
import { countRows, registryRows } from './env';

const admin: Operator = { sub: 'op-r3', perms: ['site:create'] };
const OIDC_SECRET = 'oidc-client-secret-canary-0123456789';

class FakePort implements BunSitePort {
  readonly envs = new Map<number, string>();
  readonly units = new Map<number, string>();
  readonly routes = new Map<number, string>();
  readonly discarded: number[] = [];
  failDatabase = false;

  async createDatabase(_root: string, siteId: number): Promise<{ path: string }> {
    if (this.failDatabase) throw new Error('migrate failed with canary-in-message-0123456789');
    return { path: `/fake/sites/${siteId}/db.sqlite` };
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
  async discard(_root: string, siteId: number): Promise<void> {
    this.discarded.push(siteId);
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
});
