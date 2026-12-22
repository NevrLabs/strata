/**
 * R2 — K7 and K15 at the registry API (design v0.8 §3.1 555-563, §5 785-793,
 * L2, L12; D7). The routes run through the Worker entry, so the router, the
 * authenticator and the §8 header exit path are the real ones.
 *
 * K7: no cookie is ever read on `/_strata/c/registry/*` or `/_strata/mcp`, a
 * cookie beside a valid bearer is 401, each route takes one bearer kind, a
 * one-time code is spent on every outcome, and `/login` refuses a non-loopback
 * redirect before the IdP is contacted.
 * K15: no Authorization → 401; an unknown or wrong site token → the one 404;
 * nothing written; a valid site token reads its own row only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { b64u, sha256, sha256Hex } from '../../src/auth/cookies';
import { mintCliBearer } from '../../src/auth/cli-bearer';
import { createSession } from '../../src/auth/sessions';
import worker from '../../src/control/worker';
import { issueCliCode } from '../../src/store/registry/cli-codes';
import { queueBuild } from '../../src/store/registry/builds';
import { createSite } from '../../src/store/registry/sites';
import { seedOperators } from '../../src/store/registry/operators';
import { systemActor, type Operator, type RegistryPerm } from '../../src/store/registry/types';

import { controlEnv, countRows } from './env';

const ORIGIN = 'https://control.test';
const VERIFIER = 'verifier-0123456789abcdefghijklmnopqrstuvwxyz-ABCDE';

const admin: Operator = { sub: 'op-1', perms: ['site:create', 'site:admin', 'build:run'] };

let counter = 0;
const nextSlug = (): string => `api-site-${(counter += 1)}`;

const now = (): number => Math.floor(Date.now() / 1000);

function request(path: string, init: RequestInit = {}): Promise<Response> {
  return worker.fetch(new Request(`${ORIGIN}${path}`, init), controlEnv());
}

function bearer(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

async function cliBearer(perms: readonly RegistryPerm[] = ['site:create', 'site:admin', 'build:run']): Promise<string> {
  return mintCliBearer(controlEnv(), { sub: 'op-1', perms });
}

async function sessionCookie(): Promise<string> {
  const id = await createSession(controlEnv(), {
    sub: 'op-1',
    name: 'Op One',
    clearance: 1,
    perms: ['site:create'],
    refreshEnc: null,
    idTokenEnc: null,
    accessExp: now() + 300,
    expiresAt: now() + 3600,
  });
  return `__Host-strata=${id}`;
}

/** One site with its own operator token (each fixture's hash is unique) and one build row. */
async function fixture(): Promise<{ siteId: number; buildId: number; token: string }> {
  const slug = nextSlug();
  const token = `site-token-${slug}`;
  const site = await createSite(admin, {
    slug,
    name: 'Registry API fixture',
    runtime: 'bun',
    operator_token_sha256: await sha256Hex(token),
  });
  const build = await queueBuild(admin, { site_id: site.id, kind: 'site', trigger: 'manual', mode: 'server' });
  return { siteId: site.id, buildId: build.id, token };
}

async function challengeOf(verifier: string): Promise<string> {
  return b64u(await sha256(verifier));
}

function exchange(body: unknown): Promise<Response> {
  return request('/_strata/c/cli/token', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

beforeEach(async () => {
  // The registry API never seeds (fix round 1: a refused call writes
  // nothing); seed here so the D5 cases have their rows.
  await seedOperators(systemActor, ['op-seed-1', 'op-seed-2']);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('K7: the registry API is bearer-only, one kind per route', () => {
  it('a cookie on /_strata/c/registry/* is 401', async () => {
    const { buildId } = await fixture();
    const response = await request(`/_strata/c/registry/builds/${buildId}`, {
      headers: { cookie: await sessionCookie() },
    });
    expect(response.status).toBe(401);
  });

  it('a cookie beside a valid CLI bearer is 401', async () => {
    const { buildId } = await fixture();
    const response = await request(`/_strata/c/registry/builds/${buildId}`, {
      headers: { ...bearer(await cliBearer()), cookie: await sessionCookie() },
    });
    expect(response.status).toBe(401);
  });

  it('a CLI bearer on GET /_strata/c/registry/builds/<id> is 200; an unknown id is the one 404', async () => {
    const { buildId } = await fixture();
    const token = await cliBearer();
    const found = await request(`/_strata/c/registry/builds/${buildId}`, { headers: bearer(token) });
    expect(found.status).toBe(200);
    const row = (await found.json()) as { id: number; site_id: number; state: string };
    expect(row).toMatchObject({ id: buildId, state: 'queued' });

    const missing = await request('/_strata/c/registry/builds/999999', { headers: bearer(token) });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: 'not found' });

    const notAnId = await request('/_strata/c/registry/builds/not-an-id', { headers: bearer(token) });
    expect(notAnId.status).toBe(404);
    expect(await notAnId.json()).toEqual({ error: 'not found' });
  });

  it('G7: GET builds/9007199254740993 is the one 404 and writes nothing (characterization)', async () => {
    await fixture();
    const token = await cliBearer();
    const audits = await countRows('registry_audit');
    const sites = await countRows('sites');
    const response = await request('/_strata/c/registry/builds/9007199254740993', { headers: bearer(token) });
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'not found' });
    expect(await countRows('registry_audit')).toBe(audits);
    expect(await countRows('sites')).toBe(sites);
  });

  it('G8: GET builds/<id> needs build:run — an empty or site:create bearer is 403 and writes nothing', async () => {
    const { buildId } = await fixture();
    const audits = await countRows('registry_audit');
    const sites = await countRows('sites');
    for (const perms of [[], ['site:create']] as const) {
      const response = await request(`/_strata/c/registry/builds/${buildId}`, {
        headers: bearer(await cliBearer(perms)),
      });
      expect(response.status).toBe(403);
    }
    expect(await countRows('registry_audit')).toBe(audits);
    expect(await countRows('sites')).toBe(sites);
    const ok = await request(`/_strata/c/registry/builds/${buildId}`, {
      headers: bearer(await cliBearer(['build:run'])),
    });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ id: buildId });
  });

  it('a site token on a CLI route is 401', async () => {
    const { buildId, token } = await fixture();
    const response = await request(`/_strata/c/registry/builds/${buildId}`, { headers: bearer(token) });
    expect(response.status).toBe(401);
  });

  it('a CLI bearer on sites/self is 401', async () => {
    const response = await request('/_strata/c/registry/sites/self', { headers: bearer(await cliBearer()) });
    expect(response.status).toBe(401);
  });

  it('an IdP-shaped token (a JWT of neither kind) is 401', async () => {
    const { buildId } = await fixture();
    // {"alg":"RS256","kid":"key-1"} . {"sub":"agent-1","aud":"x"} . signature
    const idpShaped =
      'eyJhbGciOiJSUzI1NiIsImtpZCI6ImtleS0xIn0.eyJzdWIiOiJhZ2VudC0xIiwiYXVkIjoieCJ9.c2lnbmF0dXJl';
    const response = await request(`/_strata/c/registry/builds/${buildId}`, { headers: bearer(idpShaped) });
    expect(response.status).toBe(401);
    const self = await request('/_strata/c/registry/sites/self', { headers: bearer(idpShaped) });
    expect(self.status).toBe(401);
  });

  it('a wrong code_verifier is 400 and the code is spent: the right verifier next is 400 too', async () => {
    const env = controlEnv();
    const sessionId = await createSession(env, {
      sub: 'op-seed-1',
      name: 'Seed One',
      clearance: 1,
      perms: ['build:run'],
      refreshEnc: null,
      idTokenEnc: null,
      accessExp: now() + 300,
      expiresAt: now() + 3600,
    });
    const code = await issueCliCode(systemActor, {
      challenge: await challengeOf(VERIFIER),
      sessionIdHash: await sha256Hex(sessionId),
      sub: 'op-seed-1',
      perms: ['build:run'],
      expiresAt: now() + 300,
    });
    const wrong = await exchange({ code, code_verifier: `${VERIFIER}-wrong` });
    expect(wrong.status).toBe(400);
    expect(await countRows('cli_codes')).toBe(0);
    const right = await exchange({ code, code_verifier: VERIFIER });
    expect(right.status).toBe(400);
  });

  it('a replayed code is 400: the first exchange mints, the second is spent', async () => {
    const env = controlEnv();
    const sessionId = await createSession(env, {
      sub: 'op-seed-1',
      name: 'Seed One',
      clearance: 1,
      perms: ['build:run'],
      refreshEnc: null,
      idTokenEnc: null,
      accessExp: now() + 300,
      expiresAt: now() + 3600,
    });
    const code = await issueCliCode(systemActor, {
      challenge: await challengeOf(VERIFIER),
      sessionIdHash: await sha256Hex(sessionId),
      sub: 'op-seed-1',
      perms: ['build:run'],
      expiresAt: now() + 300,
    });
    const first = await exchange({ code, code_verifier: VERIFIER });
    expect(first.status).toBe(200);
    const second = await exchange({ code, code_verifier: VERIFIER });
    expect(second.status).toBe(400);
  });

  it('an expired code is 400 and is spent', async () => {
    const env = controlEnv();
    const sessionId = await createSession(env, {
      sub: 'op-seed-1',
      name: 'Seed One',
      clearance: 1,
      perms: ['build:run'],
      refreshEnc: null,
      idTokenEnc: null,
      accessExp: now() + 300,
      expiresAt: now() + 3600,
    });
    const code = await issueCliCode(systemActor, {
      challenge: await challengeOf(VERIFIER),
      sessionIdHash: await sha256Hex(sessionId),
      sub: 'op-seed-1',
      perms: ['build:run'],
      expiresAt: now() - 1,
    });
    expect((await exchange({ code, code_verifier: VERIFIER })).status).toBe(400);
    expect(await countRows('cli_codes')).toBe(0);
  });

  it('a non-loopback redirect_uri on /login is 400 and the IdP is never contacted', async () => {
    let idpCalls = 0;
    vi.stubGlobal('fetch', async () => {
      idpCalls += 1;
      return new Response('{}', { status: 500 });
    });
    const challenge = await challengeOf(VERIFIER);
    for (const redirect of [
      'https://evil.example/callback',
      'http://127.0.0.1.evil.example:5000/callback',
      'http://127.0.0.1:5000/other',
      'http://localhost/callback',
      'http://192.168.1.5:5000/callback',
    ]) {
      const response = await request(
        `/_strata/c/login?code_challenge=${encodeURIComponent(challenge)}&redirect_uri=${encodeURIComponent(redirect)}`,
      );
      expect(`${redirect}: ${response.status}`).toBe(`${redirect}: 400`);
    }
    // A challenge that is not 43-128 base64url characters is 400 too.
    const bad = await request(
      `/_strata/c/login?code_challenge=short&redirect_uri=${encodeURIComponent('http://127.0.0.1:5000/callback')}`,
    );
    expect(bad.status).toBe(400);
    expect(idpCalls).toBe(0);
  });

  it('/_strata/mcp is 401 for every kind: nothing, a cookie, a site token and a CLI bearer', async () => {
    const { token: siteToken } = await fixture();
    const cookie = await sessionCookie();
    const token = await cliBearer();
    for (const headers of [
      {} as Record<string, string>,
      { cookie },
      bearer(siteToken),
      bearer(token),
      { ...bearer(token), cookie },
    ]) {
      const response = await request('/_strata/mcp', { method: 'POST', headers });
      expect(response.status).toBe(401);
    }
  });

  it('POST /_strata/c/registry/sites: a CLI bearer with site:create registers the site (201); without it 403; a bad body 400', async () => {
    const token = await cliBearer(['site:create']);
    const created = await request('/_strata/c/registry/sites', {
      method: 'POST',
      headers: { ...bearer(token), 'content-type': 'application/json' },
      body: JSON.stringify({ slug: nextSlug(), name: 'Registered site', runtime: 'cloudflare', target: 'cloudflare' }),
    });
    expect(created.status).toBe(201);
    const row = (await created.json()) as { id: number; slug: string; provisioned_at: string | null };
    expect(row.provisioned_at).toBeNull();
    expect('operator_token_sha256' in row).toBe(false);

    const denied = await request('/_strata/c/registry/sites', {
      method: 'POST',
      headers: { ...bearer(await cliBearer(['build:run'])), 'content-type': 'application/json' },
      body: JSON.stringify({ slug: nextSlug(), name: 'No permission', runtime: 'bun' }),
    });
    expect(denied.status).toBe(403);

    const badBody = await request('/_strata/c/registry/sites', {
      method: 'POST',
      headers: { ...bearer(token), 'content-type': 'application/json' },
      body: JSON.stringify({ slug: nextSlug(), name: 'Bad runtime', runtime: 'deno' }),
    });
    expect(badBody.status).toBe(400);

    const notJson = await request('/_strata/c/registry/sites', {
      method: 'POST',
      headers: { ...bearer(token), 'content-type': 'application/json' },
      body: 'not json',
    });
    expect(notJson.status).toBe(400);
  });

  it('G3: registration refuses a non-null operator_token_sha256 (400, nothing written) and accepts null (201)', async () => {
    const token = await cliBearer(['site:create']);
    const siteToken = 'site-token-registration-refused-0001';
    const hash = await sha256Hex(siteToken);
    const sites = await countRows('sites');
    const audits = await countRows('registry_audit');
    const refused = await request('/_strata/c/registry/sites', {
      method: 'POST',
      headers: { ...bearer(token), 'content-type': 'application/json' },
      body: JSON.stringify({
        slug: nextSlug(),
        name: 'Hash at registration',
        runtime: 'bun',
        operator_token_sha256: hash,
      }),
    });
    expect(refused.status).toBe(400);
    expect(await countRows('sites')).toBe(sites);
    expect(await countRows('registry_audit')).toBe(audits);
    // No token authenticates from an ordinary registration.
    const self = await request('/_strata/c/registry/sites/self', { headers: bearer(siteToken) });
    expect(self.status).toBe(404);

    const accepted = await request('/_strata/c/registry/sites', {
      method: 'POST',
      headers: { ...bearer(token), 'content-type': 'application/json' },
      body: JSON.stringify({
        slug: nextSlug(),
        name: 'Null hash',
        runtime: 'bun',
        operator_token_sha256: null,
      }),
    });
    expect(accepted.status).toBe(201);
  });

  it('everything else under /_strata/c/ is the one 404, and so is a path outside it', async () => {
    const token = await cliBearer();
    for (const path of ['/_strata/c/', '/_strata/c/json/sites', '/_strata/c/registry/unknown', '/elsewhere', '/_strata/api/pages/x']) {
      const response = await request(path, { headers: bearer(token) });
      expect(`${path}: ${response.status}`).toBe(`${path}: 404`);
      expect(await response.json()).toEqual({ error: 'not found' });
    }
  });
});

describe('K15: the site operator token and the one 404', () => {
  it('no Authorization on the registry API is 401', async () => {
    const { buildId } = await fixture();
    expect((await request(`/_strata/c/registry/builds/${buildId}`)).status).toBe(401);
    expect((await request('/_strata/c/registry/sites/self')).status).toBe(401);
    expect(
      (await request('/_strata/c/registry/sites', { method: 'POST', body: '{}' })).status,
    ).toBe(401);
  });

  it('an unknown site token is the one 404, byte-identical to a missing site', async () => {
    await fixture();
    const response = await request('/_strata/c/registry/sites/self', { headers: bearer('unknown-site-token-0001') });
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'not found' });
  });

  it('a wrong site token for a known site is the one 404, and nothing is written', async () => {
    const { token } = await fixture();
    const audits = await countRows('registry_audit');
    const response = await request('/_strata/c/registry/sites/self', { headers: bearer(`${token}-wrong`) });
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'not found' });
    expect(await countRows('registry_audit')).toBe(audits);
  });

  it('nothing is written on any refused call (registry_audit and the sites count unchanged)', async () => {
    const { buildId, token: siteToken } = await fixture();
    const audits = await countRows('registry_audit');
    const sites = await countRows('sites');
    const token = await cliBearer();
    const cookie = await sessionCookie();
    const refused = [
      await request(`/_strata/c/registry/builds/${buildId}`),
      await request(`/_strata/c/registry/builds/${buildId}`, { headers: { cookie } }),
      await request(`/_strata/c/registry/builds/${buildId}`, { headers: { ...bearer(token), cookie } }),
      await request(`/_strata/c/registry/builds/${buildId}`, { headers: bearer(siteToken) }),
      await request('/_strata/c/registry/sites/self', { headers: bearer(token) }),
      await request('/_strata/c/registry/sites/self', { headers: bearer('unknown-token-x') }),
      await request('/_strata/c/registry/sites/self', { headers: bearer('unknown-token-y') }),
      await request('/_strata/mcp', { headers: bearer(siteToken) }),
    ];
    expect(refused.map((response) => response.status)).toEqual([401, 401, 401, 401, 401, 404, 404, 401]);
    expect(await countRows('registry_audit')).toBe(audits);
    expect(await countRows('sites')).toBe(sites);
  });

  it('a valid site token on sites/self is 200 with its own row only, and no token hash', async () => {
    const { siteId, token } = await fixture();
    const other = await createSite(admin, { slug: nextSlug(), name: 'Other site', runtime: 'bun' });
    const response = await request('/_strata/c/registry/sites/self', { headers: bearer(token) });
    expect(response.status).toBe(200);
    const row = (await response.json()) as Record<string, unknown>;
    expect(row.id).toBe(siteId);
    expect(row.id).not.toBe(other.id);
    expect('operator_token_sha256' in row).toBe(false);
    expect(Object.keys(row)).toContain('slug');
    expect(JSON.stringify(row)).not.toContain(token);
  });
});
