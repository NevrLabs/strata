/**
 * R2 — the CLI's bearer and the operator's permissions (design v0.8 §3.3 607,
 * L5, L12; D3, D5). `mintCliBearer` signs HS256 with the current `kid` for
 * `strata:control` / `strata-cli` and an hour; `verifyCliBearer` takes either
 * of the two keys and nothing else; the operator's effective perms are the
 * session's claim perms intersected with the `operators` row's.
 */
import { SignJWT } from 'jose';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { bearerKeys, mintCliBearer, verifyCliBearer } from '../../src/auth/cli-bearer';
import { b64u, sha256 } from '../../src/auth/cookies';
import { createSession } from '../../src/auth/sessions';
import worker from '../../src/control/worker';
import { issueCliCode } from '../../src/store/registry/cli-codes';
import { seedOperators } from '../../src/store/registry/operators';
import { systemActor } from '../../src/store/registry/types';
import { FakeIdp } from '../auth/fake-idp';
import { controlEnv, countRows } from './env';

const ORIGIN = 'https://control.test';
const VERIFIER = 'verifier-0123456789abcdefghijklmnopqrstuvwxyz-ABCDE';
const REDIRECT = 'http://127.0.0.1:5000/callback';

const KEY_CURRENT = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
const KEY_PREVIOUS = 'AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=';
const TWO_KEYS = `test-k1:${KEY_CURRENT},test-k0:${KEY_PREVIOUS}`;
const PREVIOUS_ONLY = `test-k0:${KEY_PREVIOUS}`;
const CURRENT_ONLY = `test-k1:${KEY_CURRENT}`;

const now = (): number => Math.floor(Date.now() / 1000);
const bearerRequest = (token: string): Request =>
  new Request(`${ORIGIN}/_strata/c/registry/builds/1`, { headers: { authorization: `Bearer ${token}` } });

beforeEach(async () => {
  await seedOperators(systemActor, ['op-1', 'op-seed-1', 'op-seed-2']);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the CLI bearer (D3, L12)', () => {
  it('mintCliBearer signs HS256 with the current kid, iss strata:control, aud strata-cli and a 3600 s exp', async () => {
    const token = await mintCliBearer(controlEnv({ STRATA_BEARER_KEYS: TWO_KEYS }), {
      sub: 'op-1',
      perms: ['site:create'],
    });
    const [header, payload] = token.split('.');
    const decode = (part: string) =>
      JSON.parse(
        atob(`${part.replace(/-/g, '+').replace(/_/g, '/')}${'='.repeat((4 - (part.length % 4)) % 4)}`),
      ) as Record<string, unknown>;
    expect(decode(header)).toMatchObject({ alg: 'HS256', kid: 'test-k1' });
    const claims = decode(payload);
    expect(claims).toMatchObject({ iss: 'strata:control', aud: 'strata-cli', sub: 'op-1', perms: ['site:create'] });
    expect((claims.exp as number) - (claims.iat as number)).toBe(3600);
  });

  it('the bearer verifies with the current and the previous key, and fails once the previous key is dropped', async () => {
    // Signed by what is now the previous key (it was current before the rotation).
    const token = await mintCliBearer(controlEnv({ STRATA_BEARER_KEYS: PREVIOUS_ONLY }), {
      sub: 'op-1',
      perms: ['build:run'],
    });
    const both = await verifyCliBearer(bearerRequest(token), controlEnv({ STRATA_BEARER_KEYS: TWO_KEYS }));
    expect(both).toEqual({ sub: 'op-1', perms: ['build:run'] });
    await expect(verifyCliBearer(bearerRequest(token), controlEnv({ STRATA_BEARER_KEYS: CURRENT_ONLY }))).rejects.toThrow();
  });

  it('verifyCliBearer refuses a token of another audience, another issuer or another key', async () => {
    const [key] = bearerKeys(controlEnv({ STRATA_BEARER_KEYS: TWO_KEYS })) ?? [];
    expect(key).toBeTruthy();
    const sign = (claims: { aud: string; iss: string; key: Uint8Array<ArrayBuffer>; kid: string }) =>
      new SignJWT({ perms: [] })
        .setProtectedHeader({ alg: 'HS256', kid: claims.kid })
        .setIssuer(claims.iss)
        .setAudience(claims.aud)
        .setSubject('op-1')
        .setIssuedAt()
        .setExpirationTime(now() + 600)
        .sign(claims.key);
    const env = controlEnv({ STRATA_BEARER_KEYS: TWO_KEYS });
    for (const minted of [
      await sign({ aud: 'strata', iss: 'strata:control', key: key!.key, kid: key!.kid }),
      await sign({ aud: 'strata-cli', iss: 'https://idp.control.test', key: key!.key, kid: key!.kid }),
      await sign({ aud: 'strata-cli', iss: 'strata:control', key: new Uint8Array(32).fill(7), kid: key!.kid }),
      await sign({ aud: 'strata-cli', iss: 'strata:control', key: key!.key, kid: 'unknown-kid' }),
    ]) {
      await expect(verifyCliBearer(bearerRequest(minted), env)).rejects.toThrow();
    }
  });

  it('malformed or unset STRATA_BEARER_KEYS mints nothing (the exchange answers 503) and verifies nothing', async () => {
    const token = await mintCliBearer(controlEnv({ STRATA_BEARER_KEYS: TWO_KEYS }), { sub: 'op-1', perms: [] });
    for (const keys of [undefined, '', 'no-colon', 'test-k1:not-base64!!', `test-k1:${KEY_CURRENT},test-k0:${KEY_CURRENT},x:y`]) {
      const env = controlEnv({ STRATA_BEARER_KEYS: keys });
      await expect(mintCliBearer(env, { sub: 'op-1', perms: [] })).rejects.toThrow();
      await expect(verifyCliBearer(bearerRequest(token), env)).rejects.toThrow();
    }

    const code = await issueCliCode(systemActor, {
      challenge: b64u(await sha256(VERIFIER)),
      sessionIdHash: 'session-hash-bad-keys',
      sub: 'op-1',
      perms: ['build:run'],
      expiresAt: now() + 300,
    });
    const response = await worker.fetch(
      new Request(`${ORIGIN}/_strata/c/cli/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code, code_verifier: VERIFIER }),
      }),
      controlEnv({ STRATA_BEARER_KEYS: 'malformed' }),
    );
    expect(response.status).toBe(503);
  });
});

describe('the operator permissions (D5, L5)', () => {
  it('a row without the role grants nothing: an empty claim set mints a bearer with no perms, and sites.create is 403', async () => {
    // The operator's row grants all three; the session claims none of them.
    const sessionId = await createSession(controlEnv(), {
      sub: 'op-1',
      name: 'Op One',
      clearance: 1,
      perms: [],
      refreshEnc: null,
      idTokenEnc: null,
      accessExp: now() + 300,
      expiresAt: now() + 3600,
    });
    const challenge = b64u(await sha256(VERIFIER));
    const login = await worker.fetch(
      new Request(
        `${ORIGIN}/_strata/c/login?code_challenge=${encodeURIComponent(challenge)}&redirect_uri=${encodeURIComponent(REDIRECT)}`,
        { headers: { cookie: `__Host-strata=${sessionId}` } },
      ),
      controlEnv(),
    );
    expect(login.status).toBe(302);
    const code = new URL(login.headers.get('location') ?? '').searchParams.get('code');
    expect(code).toBeTruthy();

    const exchange = await worker.fetch(
      new Request(`${ORIGIN}/_strata/c/cli/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code, code_verifier: VERIFIER }),
      }),
      controlEnv(),
    );
    expect(exchange.status).toBe(200);
    const { access_token: token } = (await exchange.json()) as { access_token: string };

    const denied = await worker.fetch(
      new Request(`${ORIGIN}/_strata/c/registry/sites`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ slug: 'denied-site', name: 'Denied', runtime: 'bun' }),
      }),
      controlEnv(),
    );
    expect(denied.status).toBe(403);
  });

  it('a role without a row mints nothing: /login with a challenge goes to the IdP, and no code is written', async () => {
    const idp = await FakeIdp.create('https://idp-control-token.test', 'control-client');
    idp.install();
    const env = controlEnv({ OIDC_ISSUER: idp.issuer, OIDC_CLIENT_ID: idp.clientId });
    const sessionId = await createSession(env, {
      sub: 'nobody-with-a-role',
      name: 'Nobody',
      clearance: 1,
      perms: ['site:create', 'site:admin', 'build:run'],
      refreshEnc: null,
      idTokenEnc: null,
      accessExp: now() + 300,
      expiresAt: now() + 3600,
    });
    const codes = await countRows('cli_codes');
    const challenge = b64u(await sha256(VERIFIER));
    const login = await worker.fetch(
      new Request(
        `${ORIGIN}/_strata/c/login?code_challenge=${encodeURIComponent(challenge)}&redirect_uri=${encodeURIComponent(REDIRECT)}`,
        { headers: { cookie: `__Host-strata=${sessionId}` } },
      ),
      env,
    );
    expect(login.status).toBe(302);
    expect(new URL(login.headers.get('location') ?? '').origin).toBe(idp.issuer);
    expect(await countRows('cli_codes')).toBe(codes);
  });
});

describe('L12: the exchange spends the code on every outcome (fix round 1)', () => {
  async function exchange(body: unknown): Promise<Response> {
    return worker.fetch(
      new Request(`${ORIGIN}/_strata/c/cli/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
      controlEnv(),
    );
  }

  async function issue(): Promise<string> {
    return issueCliCode(systemActor, {
      challenge: b64u(await sha256(VERIFIER)),
      sessionIdHash: 'session-hash-malformed-verifier',
      sub: 'op-1',
      perms: ['build:run'],
      expiresAt: now() + 300,
    });
  }

  it('an empty code_verifier is 400 and the code is spent: the right verifier afterwards is 400', async () => {
    const code = await issue();
    const empty = await exchange({ code, code_verifier: '' });
    expect(empty.status).toBe(400);
    const right = await exchange({ code, code_verifier: VERIFIER });
    expect(right.status).toBe(400);
  });

  it('a missing code_verifier is 400 and the code is spent', async () => {
    const code = await issue();
    const missing = await exchange({ code });
    expect(missing.status).toBe(400);
    const right = await exchange({ code, code_verifier: VERIFIER });
    expect(right.status).toBe(400);
  });
});
