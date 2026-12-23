/**
 * R2 fix round 1 (design v0.8 §9 K15, L5) — "nothing written" on a refused
 * request, on a fresh isolate. The lazy operator seed (D6) runs at the lookup
 * point (the sign-in paths that need an operator), never before a registry
 * request is authenticated and never before a refused sign-in request. Each
 * case imports a fresh worker module so its first request is the one under
 * test; seed nothing in a `beforeEach`.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { b64u, sha256 } from '../../src/auth/cookies';
import { createSession } from '../../src/auth/sessions';
import { FakeIdp } from '../auth/fake-idp';

import { controlEnv, countRows, registryRows } from './env';

const ORIGIN = 'https://control.test';
const VERIFIER = 'verifier-0123456789abcdefghijklmnopqrstuvwxyz-ABCDE';
const REDIRECT = 'http://127.0.0.1:5000/callback';

const now = (): number => Math.floor(Date.now() / 1000);

async function freshWorker() {
  vi.resetModules();
  const module = await import('../../src/control/worker');
  return module.default;
}

async function challengeOf(verifier: string): Promise<string> {
  return b64u(await sha256(verifier));
}

function cookieValue(response: Response, name: string): string | null {
  for (const header of response.headers.getSetCookie()) {
    const pair = header.split(';')[0];
    const equals = pair.indexOf('=');
    if (equals > 0 && pair.slice(0, equals) === name) return pair.slice(equals + 1);
  }
  return null;
}

async function seedRows(): Promise<{ operators: string[]; audits: string[] }> {
  const operators = await registryRows<{ sub: string }>(`SELECT sub FROM operators ORDER BY sub`);
  const audits = await registryRows<{ sub: string | null }>(
    `SELECT json_extract(detail_json, '$.sub') AS sub FROM registry_audit WHERE action = 'operator_create' ORDER BY sub`,
  );
  return { operators: operators.map((row) => row.sub), audits: audits.map((row) => row.sub ?? '') };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('K15: a refused registry call writes nothing, before any operator is seeded', () => {
  it('an unknown site token on a fresh isolate is the one 404 and seeds no operator and no audit row', async () => {
    const worker = await freshWorker();
    const response = await worker.fetch(
      new Request(`${ORIGIN}/_strata/c/registry/sites/self`, {
        headers: { authorization: 'Bearer not-a-known-site-token' },
      }),
      controlEnv(),
    );
    expect(response.status).toBe(404);
    expect(await response.text()).toBe('{"error":"not found"}');
    expect(await countRows('operators')).toBe(0);
    expect(await countRows('registry_audit')).toBe(0);
  });
});

describe('G1: the lazy seed runs at the operator lookup point, never on a refused request', () => {
  it('a refused /login (bad code_challenge) is 400 and writes no operator or audit row', async () => {
    const worker = await freshWorker();
    const response = await worker.fetch(
      new Request(
        `${ORIGIN}/_strata/c/login?code_challenge=bad&redirect_uri=${encodeURIComponent(REDIRECT)}`,
      ),
      controlEnv(),
    );
    expect(response.status).toBe(400);
    expect(await countRows('operators')).toBe(0);
    expect(await countRows('registry_audit')).toBe(0);
  });

  it('a refused /callback (no tx cookie) is 400 and writes no operator or audit row', async () => {
    const worker = await freshWorker();
    const response = await worker.fetch(
      new Request(`${ORIGIN}/_strata/c/callback?code=x&state=y`),
      controlEnv(),
    );
    expect(response.status).toBe(400);
    expect(await countRows('operators')).toBe(0);
    expect(await countRows('registry_audit')).toBe(0);
  });

  it('the bootstrap still works: a live session CLI /login seeds the configured operators once each and issues a code', async () => {
    const worker = await freshWorker();
    const env = controlEnv({ STRATA_OPERATORS: 'op-seed-1,op-seed-2' });
    const sessionId = await createSession(env, {
      sub: 'op-seed-1',
      name: 'Seed One',
      clearance: 1,
      perms: ['site:create', 'build:run'],
      refreshEnc: null,
      idTokenEnc: null,
      accessExp: now() + 300,
      expiresAt: now() + 3600,
    });
    const challenge = await challengeOf(VERIFIER);
    const response = await worker.fetch(
      new Request(
        `${ORIGIN}/_strata/c/login?code_challenge=${encodeURIComponent(challenge)}&redirect_uri=${encodeURIComponent(REDIRECT)}`,
        { headers: { cookie: `__Host-strata=${sessionId}` } },
      ),
      env,
    );
    expect(response.status).toBe(302);
    const loopback = new URL(response.headers.get('location') ?? '');
    expect(`${loopback.origin}${loopback.pathname}`).toBe(REDIRECT);
    expect(loopback.searchParams.get('code')).toBeTruthy();
    const seeded = await seedRows();
    expect(seeded.operators).toEqual(['op-seed-1', 'op-seed-2']);
    expect(seeded.audits).toEqual(['op-seed-1', 'op-seed-2']);
  });

  it('the full CLI login through /callback seeds the configured operators once each and redirects with a code', async () => {
    const worker = await freshWorker();
    const idp = await FakeIdp.create('https://idp-no-writes.test', 'control-client');
    idp.install();
    idp.sub = 'op-seed-1';
    const env = controlEnv({
      OIDC_ISSUER: idp.issuer,
      OIDC_CLIENT_ID: idp.clientId,
      STRATA_OPERATORS: 'op-seed-1,op-seed-2',
    });
    const challenge = await challengeOf(VERIFIER);
    const login = await worker.fetch(
      new Request(
        `${ORIGIN}/_strata/c/login?code_challenge=${encodeURIComponent(challenge)}&redirect_uri=${encodeURIComponent(REDIRECT)}`,
      ),
      env,
    );
    expect(login.status).toBe(302);
    const authorize = new URL(login.headers.get('location') ?? '');
    expect(authorize.origin).toBe(idp.issuer);
    const tx = cookieValue(login, '__Host-strata-tx');
    expect(tx).toBeTruthy();
    const state = authorize.searchParams.get('state') ?? '';
    idp.nonce = authorize.searchParams.get('nonce') ?? undefined;
    const callback = await worker.fetch(
      new Request(`${ORIGIN}/_strata/c/callback?code=idp-code&state=${encodeURIComponent(state)}`, {
        headers: { cookie: `__Host-strata-tx=${tx}` },
      }),
      env,
    );
    expect(callback.status).toBe(302);
    const loopback = new URL(callback.headers.get('location') ?? '');
    expect(`${loopback.origin}${loopback.pathname}`).toBe(REDIRECT);
    expect(loopback.searchParams.get('code')).toBeTruthy();
    const seeded = await seedRows();
    expect(seeded.operators).toEqual(['op-seed-1', 'op-seed-2']);
    expect(seeded.audits).toEqual(['op-seed-1', 'op-seed-2']);
  });
});
