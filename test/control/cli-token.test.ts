/**
 * R2 — the CLI's bearer and the operator's permissions (design v0.8 §3.3 607,
 * L5, L12; D3, D5). `mintCliBearer` signs HS256 with the current `kid` for
 * `strata:control` / `strata-cli` and an hour; `verifyCliBearer` takes either
 * of the two keys and nothing else; the operator's effective perms are the
 * session's claim perms intersected with the `operators` row's.
 */
import { SignJWT } from 'jose';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { mintCliBearer, verifyCliBearer } from '../../src/auth/cli-bearer';
import { b64u, sha256, sha256Hex, unb64u } from '../../src/auth/cookies';
import { createSession, deleteSession } from '../../src/auth/sessions';
import worker from '../../src/control/worker';
import { issueCliCode } from '../../src/store/registry/cli-codes';
import { seedOperators } from '../../src/store/registry/operators';
import { systemActor, type RegistryPerm } from '../../src/store/registry/types';
import { FakeIdp } from '../auth/fake-idp';
import { controlEnv, countRows, registryExecute } from './env';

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
    const key = unb64u(KEY_CURRENT);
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
      await sign({ aud: 'strata', iss: 'strata:control', key, kid: 'test-k1' }),
      await sign({ aud: 'strata-cli', iss: 'https://idp.control.test', key, kid: 'test-k1' }),
      await sign({ aud: 'strata-cli', iss: 'strata:control', key: new Uint8Array(32).fill(7), kid: 'test-k1' }),
      await sign({ aud: 'strata-cli', iss: 'strata:control', key, kid: 'unknown-kid' }),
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

    const env = controlEnv();
    const sessionId = await createSession(env, {
      sub: 'op-1',
      name: 'Op One',
      clearance: 1,
      perms: ['build:run'],
      refreshEnc: null,
      idTokenEnc: null,
      accessExp: now() + 300,
      expiresAt: now() + 3600,
    });
    const code = await issueCliCode(systemActor, {
      challenge: b64u(await sha256(VERIFIER)),
      sessionIdHash: await sha256Hex(sessionId),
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
    const env = controlEnv();
    const sessionId = await createSession(env, {
      sub: 'op-1',
      name: 'Op One',
      clearance: 1,
      perms: ['build:run'],
      refreshEnc: null,
      idTokenEnc: null,
      accessExp: now() + 300,
      expiresAt: now() + 3600,
    });
    return issueCliCode(systemActor, {
      challenge: b64u(await sha256(VERIFIER)),
      sessionIdHash: await sha256Hex(sessionId),
      sub: 'op-1',
      perms: ['build:run'],
      expiresAt: now() + 300,
    });
  }

  it('an empty code_verifier is 400, the code is spent, and the right verifier afterwards is 400', async () => {
    const code = await issue();
    const empty = await exchange({ code, code_verifier: '' });
    expect(empty.status).toBe(400);
    expect(await countRows('cli_codes')).toBe(0);
    const right = await exchange({ code, code_verifier: VERIFIER });
    expect(right.status).toBe(400);
  });

  it('a missing code_verifier is 400, the code is spent, and the right verifier afterwards is 400', async () => {
    const code = await issue();
    const missing = await exchange({ code });
    expect(missing.status).toBe(400);
    expect(await countRows('cli_codes')).toBe(0);
    const right = await exchange({ code, code_verifier: VERIFIER });
    expect(right.status).toBe(400);
  });

  it('a non-string code_verifier is 400 and the code is spent, with no row left', async () => {
    const code = await issue();
    const bad = await exchange({ code, code_verifier: 123 });
    expect(bad.status).toBe(400);
    expect(await countRows('cli_codes')).toBe(0);
    const right = await exchange({ code, code_verifier: VERIFIER });
    expect(right.status).toBe(400);
    expect(await countRows('cli_codes')).toBe(0);
  });
});

describe('D3: the bearer verifier contract (G5)', () => {
  const env = controlEnv({ STRATA_BEARER_KEYS: TWO_KEYS });
  const key = unb64u(KEY_CURRENT);

  async function signed(
    payload: Record<string, unknown>,
    claims: { aud?: string | string[]; iat?: number; exp?: number } = {},
  ): Promise<string> {
    let jwt = new SignJWT(payload)
      .setProtectedHeader({ alg: 'HS256', kid: 'test-k1' })
      .setIssuer('strata:control')
      .setSubject('op-1');
    if (claims.aud !== undefined) jwt = jwt.setAudience(claims.aud);
    if (claims.iat !== undefined) jwt = jwt.setIssuedAt(claims.iat);
    if (claims.exp !== undefined) jwt = jwt.setExpirationTime(claims.exp);
    return jwt.sign(key);
  }

  it('refuses a token without exp, without iat, or with a lifetime over one hour', async () => {
    const at = now();
    for (const token of [
      await signed({ perms: [] }, { aud: 'strata-cli', iat: at }),
      await signed({ perms: [] }, { aud: 'strata-cli', exp: at + 600 }),
      await signed({ perms: [] }, { aud: 'strata-cli', iat: at, exp: at + 7200 }),
    ]) {
      await expect(verifyCliBearer(bearerRequest(token), env)).rejects.toThrow();
    }
  });

  it('refuses a list audience (one entry or many) and a non-array or non-string perms claim', async () => {
    const at = now();
    for (const token of [
      await signed({ perms: [] }, { aud: ['strata-cli'], iat: at, exp: at + 600 }),
      await signed({ perms: [] }, { aud: ['strata-cli', 'other'], iat: at, exp: at + 600 }),
      await signed({ perms: 'build:run' }, { aud: 'strata-cli', iat: at, exp: at + 600 }),
      await signed({ perms: ['build:run', 1] }, { aud: 'strata-cli', iat: at, exp: at + 600 }),
    ]) {
      await expect(verifyCliBearer(bearerRequest(token), env)).rejects.toThrow();
    }
    const good = await signed({ perms: ['build:run'] }, { aud: 'strata-cli', iat: at, exp: at + 600 });
    expect(await verifyCliBearer(bearerRequest(good), env)).toEqual({ sub: 'op-1', perms: ['build:run'] });
  });

  it('refuses an empty key slot in STRATA_BEARER_KEYS for both mint and verify', async () => {
    const valid = await mintCliBearer(controlEnv(), { sub: 'op-1', perms: [] });
    const malformed = controlEnv({ STRATA_BEARER_KEYS: `test-k1:${KEY_CURRENT},` });
    await expect(mintCliBearer(malformed, { sub: 'op-1', perms: [] })).rejects.toThrow();
    await expect(verifyCliBearer(bearerRequest(valid), malformed)).rejects.toThrow();
  });

  it('a single configured current key still mints and verifies (the steady state after a rotation)', async () => {
    const steady = controlEnv({ STRATA_BEARER_KEYS: CURRENT_ONLY });
    const token = await mintCliBearer(steady, { sub: 'op-1', perms: ['build:run'] });
    expect(await verifyCliBearer(bearerRequest(token), steady)).toEqual({ sub: 'op-1', perms: ['build:run'] });
  });

  it('refuses a future-dated iat and an iat older than the bearer lifetime', async () => {
    const at = now();
    const future = await signed({ perms: [] }, { aud: 'strata-cli', iat: at + 3600, exp: at + 4200 });
    await expect(verifyCliBearer(bearerRequest(future), env)).rejects.toThrow();
    const old = await signed({ perms: [] }, { aud: 'strata-cli', iat: at - 4000, exp: at + 600 });
    await expect(verifyCliBearer(bearerRequest(old), env)).rejects.toThrow();
  });
});

describe('L12: a pending grant does not outlive its authority (G4)', () => {
  async function issueFor(
    sub: string,
    perms: readonly RegistryPerm[] = ['site:create', 'build:run'],
  ): Promise<{ sessionId: string; sessionIdHash: string; code: string }> {
    const env = controlEnv();
    const sessionId = await createSession(env, {
      sub,
      name: sub,
      clearance: 1,
      perms,
      refreshEnc: null,
      idTokenEnc: null,
      accessExp: now() + 300,
      expiresAt: now() + 3600,
    });
    const sessionIdHash = await sha256Hex(sessionId);
    const code = await issueCliCode(systemActor, {
      challenge: b64u(await sha256(VERIFIER)),
      sessionIdHash,
      sub,
      perms,
      expiresAt: now() + 300,
    });
    return { sessionId, sessionIdHash, code };
  }

  async function exchange(code: string, env = controlEnv()): Promise<Response> {
    return worker.fetch(
      new Request(`${ORIGIN}/_strata/c/cli/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code, code_verifier: VERIFIER }),
      }),
      env,
    );
  }

  it('a code whose session was deleted is 400, mints no bearer and leaves no cli_codes row', async () => {
    const { sessionIdHash, code } = await issueFor('op-1');
    await deleteSession(controlEnv(), sessionIdHash);
    const response = await exchange(code);
    expect(response.status).toBe(400);
    const body = (await response.json()) as Record<string, unknown>;
    expect('access_token' in body).toBe(false);
    expect(await countRows('cli_codes')).toBe(0);
  });

  it('a code whose session expired is 400', async () => {
    const { sessionIdHash, code } = await issueFor('op-1');
    await registryExecute(`UPDATE sessions SET expires_at = ? WHERE id_hash = ?`, now() - 1, sessionIdHash);
    const response = await exchange(code);
    expect(response.status).toBe(400);
  });

  it('a code whose session access token has expired is 400, mints no bearer and leaves no cli_codes row', async () => {
    const { sessionIdHash, code } = await issueFor('op-1');
    await registryExecute(`UPDATE sessions SET access_exp = ? WHERE id_hash = ?`, now() - 1, sessionIdHash);
    const response = await exchange(code);
    expect(response.status).toBe(400);
    const body = (await response.json()) as Record<string, unknown>;
    expect('access_token' in body).toBe(false);
    expect(await countRows('cli_codes')).toBe(0);
  });

  it('the same code with a live session access token mints a bearer', async () => {
    const { code } = await issueFor('op-1');
    const response = await exchange(code);
    expect(response.status).toBe(200);
  });

  it('a code whose operator row was deleted is 400 (the sub is removed from STRATA_OPERATORS first)', async () => {
    const { code } = await issueFor('op-seed-1');
    await registryExecute(`DELETE FROM operators WHERE sub = ?`, 'op-seed-1');
    const response = await exchange(code, controlEnv({ STRATA_OPERATORS: '' }));
    expect(response.status).toBe(400);
  });

  it('the bearer perms are narrowed to the live operator row: site:create is dropped after the issue', async () => {
    const { code } = await issueFor('op-1', ['site:create', 'build:run']);
    await registryExecute(`UPDATE operators SET perms_json = ? WHERE sub = ?`, JSON.stringify(['build:run']), 'op-1');
    const response = await exchange(code);
    expect(response.status).toBe(200);
    const { access_token: token } = (await response.json()) as { access_token: string };
    const segment = token.split('.')[1];
    const payload = JSON.parse(
      atob(`${segment.replace(/-/g, '+').replace(/_/g, '/')}${'='.repeat((4 - (segment.length % 4)) % 4)}`),
    ) as { perms: string[] };
    expect(payload.perms).toEqual(['build:run']);
  });
});
