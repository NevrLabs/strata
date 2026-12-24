/**
 * N3 — the three site routes of the registry API (design v0.8 §3.1 559-564, §3.3, §6.1, §6.3;
 * K7, K12, K15), through the Worker entry: the lease (`sites/self/lease`), the pull credential
 * (`sites/self/projects/<id>/credential`) and the build event (`sites/self/events`). The site's
 * operator token alone authenticates (K15: 401 without it, the one 404 for an unknown token or
 * a project that is not the site's); a CLI bearer or a cookie is 401 (K7).
 */
import { describe, expect, it } from 'vitest';

import { sha256Hex } from '../../src/auth/cookies';
import { mintCliBearer } from '../../src/auth/cli-bearer';
import { createSession } from '../../src/auth/sessions';
import worker from '../../src/control/worker';
import { createProject } from '../../src/store/registry/projects';
import { createSource } from '../../src/store/registry/sources';
import { putSecret } from '../../src/store/registry/secrets';
import { createSite } from '../../src/store/registry/sites';
import { queueBuild } from '../../src/store/registry/builds';
import type { Operator, RegistryPerm } from '../../src/store/registry/types';

import { controlEnv, countRows, registryRows } from './env';

const ORIGIN = 'https://control.test';
/** A throwaway credential for the sealed secret; not a real key. */
const PLAINTEXT = JSON.stringify({
  app_id: '123456',
  private_key: '-----BEGIN PRIVATE KEY-----\nthrowaway\n-----END PRIVATE KEY-----',
  installation_id: '42',
});
const admin: Operator = { sub: 'op-1', perms: ['site:create', 'site:admin', 'build:run'] };

let counter = 0;

function request(path: string, init: RequestInit = {}): Promise<Response> {
  return worker.fetch(new Request(`${ORIGIN}${path}`, init), controlEnv());
}

const bearer = (token: string): Record<string, string> => ({ authorization: `Bearer ${token}` });

const post = (path: string, body: unknown, token: string): Promise<Response> =>
  request(path, { method: 'POST', headers: { ...bearer(token), 'content-type': 'application/json' }, body: JSON.stringify(body) });

const del = (path: string, body: unknown, token: string): Promise<Response> =>
  request(path, { method: 'DELETE', headers: { ...bearer(token), 'content-type': 'application/json' }, body: JSON.stringify(body) });

const json = async <T>(response: Response): Promise<T> => (await response.json()) as T;

async function cliBearer(perms: readonly RegistryPerm[] = ['site:create', 'site:admin', 'build:run']): Promise<string> {
  return mintCliBearer(controlEnv(), { sub: 'op-1', perms });
}

async function sessionCookie(): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const id = await createSession(controlEnv(), {
    sub: 'op-1',
    name: 'Op One',
    clearance: 1,
    perms: ['site:create'],
    refreshEnc: null,
    idTokenEnc: null,
    accessExp: now + 300,
    expiresAt: now + 3600,
  });
  return `__Host-strata=${id}`;
}

/** A site with its own operator token, a pull project and a sealed credential. */
async function fixture(slug: string): Promise<{ siteId: number; projectId: number; token: string }> {
  const token = `site-token-${slug}`;
  const site = await createSite(admin, { slug, name: `Site ${slug}`, runtime: 'bun', operator_token_sha256: await sha256Hex(token) });
  const project = await createProject(admin, { site_id: site.id, slug: 'pull', source_kind: 'github_pull' });
  const secret = await putSecret(admin, { project_id: project.id, kind: 'github_pull', name: 'github-pull', plaintext: PLAINTEXT });
  await createSource(admin, { project_id: project.id, kind: 'github_pull', repo: 'acme/docs', ref: 'main', credential_id: secret.id });
  return { siteId: site.id, projectId: project.id, token };
}

const LEASE = '/_strata/c/registry/sites/self/lease';
const EVENTS = '/_strata/c/registry/sites/self/events';
const credentialPath = (projectId: number | string): string => `/_strata/c/registry/sites/self/projects/${projectId}/credential`;

describe('N3 — the site\'s routes on the registry API (K7, K12, K15)', () => {
  it('n3-credential-release-k15: 401 without the site token; 404 for an unknown token and for another site\'s token on my project; 200 with it, once audited', async () => {
    const mine = await fixture(`n3-release-${(counter += 1)}`);
    const other = await fixture(`n3-release-${(counter += 1)}`);
    const path = credentialPath(mine.projectId);
    const audits = await countRows('registry_audit');

    expect((await request(path)).status).toBe(401);
    const unknown = await request(path, { headers: bearer('unknown-site-token-n3') });
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toEqual({ error: 'not found' });
    const foreign = await request(path, { headers: bearer(other.token) });
    expect(foreign.status).toBe(404);
    expect(await foreign.json()).toEqual({ error: 'not found' });
    expect((await request(credentialPath(999999), { headers: bearer(mine.token) })).status).toBe(404);
    expect((await request(credentialPath('not-an-id'), { headers: bearer(mine.token) })).status).toBe(404);
    // Nothing written on any refusal (K15).
    expect(await countRows('registry_audit')).toBe(audits);

    const ok = await request(path, { headers: bearer(mine.token) });
    expect(ok.status).toBe(200);
    const released = await json<Record<string, unknown>>(ok);
    expect(released).toEqual({
      app_id: '123456',
      installation_id: '42',
      private_key: expect.stringContaining('PRIVATE KEY'),
    });
    expect(JSON.stringify(released)).not.toMatch(/ciphertext|v1:/);
    expect(await countRows('registry_audit')).toBe(audits + 1);
    const rows = await registryRows<{ actor_sub: string | null; action: string }>(
      `SELECT actor_sub, action FROM registry_audit WHERE action = 'credential_release' AND site_id = ?`,
      mine.siteId,
    );
    expect(rows).toEqual([{ actor_sub: `site:${mine.siteId}`, action: 'credential_release' }]);

    // The other kinds never read a credential (K7).
    expect((await request(path, { headers: bearer(await cliBearer()) })).status).toBe(401);
    expect((await request(path, { headers: { cookie: await sessionCookie() } })).status).toBe(401);
    expect((await request(path, { method: 'POST', headers: bearer(mine.token) })).status).toBe(405);
  });

  it('n3-lease-route: a site takes its lease (200), a second take is 409, the release by holder and epoch is 200, and the next take has the next epoch', async () => {
    const mine = await fixture(`n3-lease-${(counter += 1)}`);
    const first = await post(LEASE, { holder: 'tick-a', ttl: 60 }, mine.token);
    expect(first.status).toBe(200);
    const lease = await json<{ epoch: number; expires_at: number }>(first);
    expect(lease.epoch).toBe(1);
    expect(lease.expires_at).toBeGreaterThan(Math.floor(Date.now() / 1000));

    expect((await post(LEASE, { holder: 'tick-b', ttl: 60 }, mine.token)).status).toBe(409);
    expect((await post(LEASE, { holder: 'tick-a', ttl: 0 }, mine.token)).status).toBe(400);
    expect((await post(LEASE, { holder: 'tick-a', ttl: 901 }, mine.token)).status).toBe(400);
    expect((await post(LEASE, { holder: '', ttl: 60 }, mine.token)).status).toBe(400);

    // The wrong holder does not release; the right holder and epoch do.
    expect((await del(LEASE, { holder: 'tick-b', epoch: lease.epoch }, mine.token)).status).toBe(409);
    expect((await del(LEASE, { holder: 'tick-a', epoch: lease.epoch }, mine.token)).status).toBe(200);
    const again = await json<{ epoch: number }>(await post(LEASE, { holder: 'tick-b', ttl: 60 }, mine.token));
    expect(again.epoch).toBe(2);

    // A lease is the site's own: another site's token is its own lease, a CLI bearer is 401 (K7).
    const other = await fixture(`n3-lease-${(counter += 1)}`);
    expect(await json<{ epoch: number }>(await post(LEASE, { holder: 'tick-c', ttl: 60 }, other.token))).toEqual({ epoch: 1, expires_at: expect.any(Number) });
    expect((await post(LEASE, { holder: 'tick-cli', ttl: 60 }, await cliBearer())).status).toBe(401);
    expect((await request(LEASE, { method: 'POST', headers: { cookie: await sessionCookie() } })).status).toBe(401);
    expect((await request(LEASE, { method: 'PUT', headers: bearer(mine.token) })).status).toBe(405);
  });

  it('n3-events-route: the first build_queued event is 201 and the second 200 with the same row; another site\'s project is 404; a bad event is 400; the other kinds are 401', async () => {
    const mine = await fixture(`n3-events-${(counter += 1)}`);
    const event = { type: 'build_queued', project_id: mine.projectId, kind: 'ingest', trigger: 'manual', mode: 'server' };

    const first = await post(EVENTS, event, mine.token);
    expect(first.status).toBe(201);
    const created = await json<{ build: Record<string, unknown>; created: boolean }>(first);
    expect(created.created).toBe(true);
    expect(created.build).toMatchObject({
      site_id: mine.siteId,
      project_id: mine.projectId,
      kind: 'ingest',
      trigger: 'manual',
      state: 'queued',
      mode: 'server',
      generation: null,
    });

    const second = await post(EVENTS, { ...event, trigger: 'pull' }, mine.token);
    expect(second.status).toBe(200);
    expect(await json<{ build: { id: unknown }; created: boolean }>(second)).toMatchObject({ build: { id: created.build.id }, created: false });
    expect(await registryRows(`SELECT id FROM builds WHERE site_id = ?`, mine.siteId)).toHaveLength(1);
    expect(
      await registryRows(`SELECT id FROM registry_audit WHERE site_id = ? AND action IN ('project_trigger', 'build_queued')`, mine.siteId),
    ).toHaveLength(2);

    // K15: a project that is not this site's is the one 404, as an unknown one is.
    const other = await fixture(`n3-events-${(counter += 1)}`);
    const foreign = await post(EVENTS, { ...event, project_id: other.projectId }, mine.token);
    expect(foreign.status).toBe(404);
    expect(await foreign.json()).toEqual({ error: 'not found' });
    expect((await post(EVENTS, { ...event, project_id: 999999 }, mine.token)).status).toBe(404);

    for (const bad of [
      { ...event, type: 'something_else' },
      { ...event, kind: 'bin' },
      { ...event, trigger: 'nope' },
      { ...event, mode: 'both' },
      { ...event, project_id: '7' },
    ]) {
      expect((await post(EVENTS, bad, mine.token)).status).toBe(400);
    }
    expect(
      (await request(EVENTS, { method: 'POST', headers: { ...bearer(mine.token), 'content-type': 'application/json' }, body: 'not json' })).status,
    ).toBe(400);
    expect((await request(EVENTS, { method: 'POST', body: '{}' })).status).toBe(401);
    expect((await post(EVENTS, event, await cliBearer())).status).toBe(401);
    expect((await request(EVENTS, { method: 'GET', headers: bearer(mine.token) })).status).toBe(405);
    expect(await registryRows(`SELECT id FROM builds WHERE site_id = ?`, mine.siteId)).toHaveLength(1);
  });

  it('n3-events-route-finish: the build_finished event ends the site\'s queued build (200, the row); a bad one is 400, an unknown build the one 404, a CLI bearer 401; the next build_queued is 201 again', async () => {
    const mine = await fixture(`n3-finish-${(counter += 1)}`);
    const event = { type: 'build_queued', project_id: mine.projectId, kind: 'ingest', trigger: 'manual', mode: 'server' };
    const queued = await json<{ build: { id: number } }>(await post(EVENTS, event, mine.token));
    const finish = { type: 'build_finished', build_id: queued.build.id, state: 'active', error_category: null };

    for (const bad of [{ ...finish, build_id: '1' }, { ...finish, state: 'done' }, { ...finish, error_category: 'x'.repeat(65) }]) {
      expect((await post(EVENTS, bad, mine.token)).status).toBe(400);
    }
    expect((await post(EVENTS, finish, await cliBearer())).status).toBe(401);
    expect((await post(EVENTS, { ...finish, build_id: 999999 }, mine.token)).status).toBe(404);

    const ended = await post(EVENTS, finish, mine.token);
    expect(ended.status).toBe(200);
    const row = await json<{ id: number; state: string; finished_at: string | null }>(ended);
    expect(row).toMatchObject({ id: queued.build.id, state: 'active' });
    expect(row.finished_at).not.toBeNull();
    // A build ends once: the second report is the 409.
    expect((await post(EVENTS, finish, mine.token)).status).toBe(409);
    // Nothing is queued any more: the project's next trigger queues again (B2).
    expect((await post(EVENTS, event, mine.token)).status).toBe(201);
    expect(await registryRows(`SELECT id FROM registry_audit WHERE site_id = ? AND action = 'build_run'`, mine.siteId)).toHaveLength(1);
  });

  it('n3-events-route-server-ingest-only: the site token cannot queue or finish a static deploy build — the one 404, nothing written', async () => {
    const mine = await fixture(`n3-server-ingest-${(counter += 1)}`);
    const attempts = [
      { type: 'build_queued', project_id: mine.projectId, kind: 'deploy', trigger: 'manual', mode: 'static' },
      { type: 'build_queued', project_id: mine.projectId, kind: 'deploy', trigger: 'manual', mode: 'server' },
      { type: 'build_queued', project_id: mine.projectId, kind: 'ingest', trigger: 'manual', mode: 'static' },
    ];
    for (const event of attempts) {
      const refused = await post(EVENTS, event, mine.token);
      expect(refused.status).toBe(404);
      expect(await refused.json()).toEqual({ error: 'not found' });
    }
    expect(await registryRows(`SELECT id FROM builds WHERE site_id = ?`, mine.siteId)).toHaveLength(0);

    const staged = await queueBuild(admin, {
      site_id: mine.siteId,
      project_id: mine.projectId,
      kind: 'deploy',
      trigger: 'manual',
      mode: 'static',
    });
    const refused = await post(
      EVENTS,
      { type: 'build_finished', build_id: staged.id, state: 'active', error_category: null },
      mine.token,
    );
    expect(refused.status).toBe(404);
    expect(await refused.json()).toEqual({ error: 'not found' });
    expect(await registryRows(`SELECT state FROM builds WHERE id = ?`, staged.id)).toEqual([{ state: 'queued' }]);
    expect(await registryRows(`SELECT id FROM registry_audit WHERE action = 'build_run' AND site_id = ?`, mine.siteId)).toHaveLength(0);
  });
});
