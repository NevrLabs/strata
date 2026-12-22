/**
 * R2 — the §8 headers on every control-plane answer (design v0.8 §8,
 * src/plugin/middleware.ts:26-36; D7): `Cache-Control: private, no-store`,
 * `Referrer-Policy: same-origin`, `X-Content-Type-Options: nosniff` and the
 * fixed CSP — set once in the handler's exit path, on the registry API's
 * answers too.
 */
import { beforeEach, describe, expect, it } from 'vitest';

import { mintCliBearer } from '../../src/auth/cli-bearer';
import { sha256Hex } from '../../src/auth/cookies';
import worker from '../../src/control/worker';
import { CSP } from '../../src/csp';
import { queueBuild } from '../../src/store/registry/builds';
import { createSite } from '../../src/store/registry/sites';
import { seedOperators } from '../../src/store/registry/operators';
import { systemActor, type Operator } from '../../src/store/registry/types';
import { FakeIdp } from '../auth/fake-idp';
import { controlEnv } from './env';

const ORIGIN = 'https://control.test';
const SITE_TOKEN = 'site-token-headers-0001';
const admin: Operator = { sub: 'op-1', perms: ['site:create', 'site:admin', 'build:run'] };

function request(path: string, init: RequestInit = {}, env = controlEnv()): Promise<Response> {
  return worker.fetch(new Request(`${ORIGIN}${path}`, init), env);
}

beforeEach(async () => {
  await seedOperators(systemActor, ['op-1', 'op-seed-1', 'op-seed-2']);
});

describe('§8 headers on every control-plane answer', () => {
  it('carries private, no-store; same-origin; nosniff; and the fixed CSP on every route', async () => {
    const idp = await FakeIdp.create('https://idp-control-headers.test', 'control-client');
    idp.install();
    const withIdp = controlEnv({ OIDC_ISSUER: idp.issuer, OIDC_CLIENT_ID: idp.clientId });
    const site = await createSite(admin, {
      slug: 'headers-site',
      name: 'Headers site',
      runtime: 'bun',
      operator_token_sha256: await sha256Hex(SITE_TOKEN),
    });
    const build = await queueBuild(admin, { site_id: site.id, kind: 'site', trigger: 'manual', mode: 'server' });
    const token = await mintCliBearer(controlEnv(), { sub: 'op-1', perms: ['site:create', 'build:run'] });

    const cases: [string, Response][] = [
      ['registry builds', await request(`/_strata/c/registry/builds/${build.id}`, { headers: { authorization: `Bearer ${token}` } })],
      ['registry builds missing', await request('/_strata/c/registry/builds/999999', { headers: { authorization: `Bearer ${token}` } })],
      ['registry sites self', await request('/_strata/c/registry/sites/self', { headers: { authorization: `Bearer ${SITE_TOKEN}` } })],
      [
        'registry sites create',
        await request('/_strata/c/registry/sites', {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: JSON.stringify({ slug: 'headers-registered', name: 'Registered', runtime: 'bun' }),
        }),
      ],
      ['registry unauthorized', await request('/_strata/c/registry/sites/self')],
      ['mcp', await request('/_strata/mcp', { method: 'POST' })],
      ['unknown control path', await request('/_strata/c/nope')],
      ['outside', await request('/elsewhere')],
      ['login', await request('/_strata/c/login', {}, withIdp)],
      ['callback without parameters', await request('/_strata/c/callback', {}, withIdp)],
      ['logout cross-origin', await request('/_strata/c/logout', { method: 'POST', headers: { origin: 'https://evil.example' } }, withIdp)],
      [
        'cli token bad body',
        await request('/_strata/c/cli/token', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: 'not json',
        }),
      ],
    ];
    expect(cases.map(([label, response]) => `${label}: ${response.status}`)).toEqual([
      'registry builds: 200',
      'registry builds missing: 404',
      'registry sites self: 200',
      'registry sites create: 201',
      'registry unauthorized: 401',
      'mcp: 401',
      'unknown control path: 404',
      'outside: 404',
      'login: 302',
      'callback without parameters: 400',
      'logout cross-origin: 403',
      'cli token bad body: 400',
    ]);
    for (const [label, response] of cases) {
      expect(`${label}: cache-control=${response.headers.get('cache-control')}`).toBe(
        `${label}: cache-control=private, no-store`,
      );
      expect(`${label}: referrer-policy=${response.headers.get('referrer-policy')}`).toBe(
        `${label}: referrer-policy=same-origin`,
      );
      expect(`${label}: x-content-type-options=${response.headers.get('x-content-type-options')}`).toBe(
        `${label}: x-content-type-options=nosniff`,
      );
      expect(`${label}: content-security-policy=${response.headers.get('content-security-policy')}`).toBe(
        `${label}: content-security-policy=${CSP}`,
      );
    }
  });
});
