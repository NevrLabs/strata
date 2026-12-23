/**
 * R2 — the control plane's operator BFF (design v0.8 §3.1 550-551, L12; K8,
 * D4, D5). The real routes through the Worker entry against a fake IdP:
 * `/login` → `/callback` → the session and the CLI's one-time code, the
 * renewal without the IdP, and `/logout`'s same-origin gate (K8).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { b64u, sha256 } from '../../src/auth/cookies';
import { createSession } from '../../src/auth/sessions';
import worker from '../../src/control/worker';
import { seedOperators } from '../../src/store/registry/operators';
import { systemActor } from '../../src/store/registry/types';
import { FakeIdp } from '../auth/fake-idp';
import { controlEnv, countRows } from './env';

const ORIGIN = 'https://control.test';
const VERIFIER = 'verifier-0123456789abcdefghijklmnopqrstuvwxyz-ABCDE';
const REDIRECT = 'http://127.0.0.1:5000/callback';

const now = (): number => Math.floor(Date.now() / 1000);

let idp: FakeIdp;
let issuerCounter = 0;

function env() {
  return controlEnv({ OIDC_ISSUER: idp.issuer, OIDC_CLIENT_ID: idp.clientId });
}

function request(path: string, init: RequestInit = {}): Promise<Response> {
  return worker.fetch(new Request(`${ORIGIN}${path}`, init), env());
}

function cookieValue(response: Response, name: string): string | null {
  for (const header of response.headers.getSetCookie()) {
    const pair = header.split(';')[0];
    const equals = pair.indexOf('=');
    if (equals > 0 && pair.slice(0, equals) === name) return pair.slice(equals + 1);
  }
  return null;
}

async function challengeOf(verifier: string): Promise<string> {
  return b64u(await sha256(verifier));
}

beforeEach(async () => {
  issuerCounter += 1;
  idp = await FakeIdp.create(`https://idp-control-routes-${issuerCounter}.test`, 'control-client');
  idp.sub = 'op-1';
  idp.roles = { 'strata:site:create': { 'org-1': 'example.com' } };
  idp.install();
  await seedOperators(systemActor, ['op-1', 'op-seed-1', 'op-seed-2']);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the operator BFF (L12)', () => {
  it('GET /_strata/c/login sends the browser to the IdP with the control plane callback and a sealed tx cookie', async () => {
    const response = await request('/_strata/c/login');
    expect(response.status).toBe(302);
    const location = new URL(response.headers.get('location') ?? '');
    expect(location.origin).toBe(idp.issuer);
    expect(location.searchParams.get('redirect_uri')).toBe(`${ORIGIN}/_strata/c/callback`);
    expect(location.searchParams.get('code_challenge_method')).toBe('S256');
    expect(location.searchParams.get('client_id')).toBe(idp.clientId);
    expect(cookieValue(response, '__Host-strata-tx')).toBeTruthy();
  });

  it('/callback exchanges the code, creates the session in the registry database and redirects to /_strata/c/', async () => {
    const before = await countRows('sessions');
    const login = await request('/_strata/c/login');
    const location = new URL(login.headers.get('location') ?? '');
    const tx = cookieValue(login, '__Host-strata-tx');
    const state = location.searchParams.get('state') ?? '';
    idp.nonce = location.searchParams.get('nonce') ?? undefined;

    const callback = await request(`/_strata/c/callback?code=idp-code&state=${encodeURIComponent(state)}`, {
      headers: { cookie: `__Host-strata-tx=${tx}` },
    });
    expect(callback.status).toBe(302);
    expect(callback.headers.get('location')).toBe('/_strata/c/');
    expect(cookieValue(callback, '__Host-strata')).toBeTruthy();
    expect(await countRows('sessions')).toBe(before + 1);
  });

  it('a CLI login (/login with code_challenge and a loopback redirect_uri) sends the browser to the loopback with a code; the exchange mints a bearer with the claim ∩ row perms', async () => {
    const challenge = await challengeOf(VERIFIER);
    const login = await request(
      `/_strata/c/login?code_challenge=${encodeURIComponent(challenge)}&redirect_uri=${encodeURIComponent(REDIRECT)}`,
    );
    expect(login.status).toBe(302);
    const authorize = new URL(login.headers.get('location') ?? '');
    expect(authorize.origin).toBe(idp.issuer);
    const tx = cookieValue(login, '__Host-strata-tx');
    const state = authorize.searchParams.get('state') ?? '';
    idp.nonce = authorize.searchParams.get('nonce') ?? undefined;

    const callback = await request(`/_strata/c/callback?code=idp-code&state=${encodeURIComponent(state)}`, {
      headers: { cookie: `__Host-strata-tx=${tx}` },
    });
    expect(callback.status).toBe(302);
    const loopback = new URL(callback.headers.get('location') ?? '');
    expect(`${loopback.origin}${loopback.pathname}`).toBe(REDIRECT);
    const code = loopback.searchParams.get('code');
    expect(code).toBeTruthy();

    const exchange = await request('/_strata/c/cli/token', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code, code_verifier: VERIFIER }),
    });
    expect(exchange.status).toBe(200);
    const token = (await exchange.json()) as { access_token: string; token_type: string; expires_in: number };
    expect(token.token_type).toBe('Bearer');
    expect(token.expires_in).toBe(3600);
    // The ID token's role is site:create only; the row carries all three.
    const segment = token.access_token.split('.')[1];
    const payload = JSON.parse(
      atob(`${segment.replace(/-/g, '+').replace(/_/g, '/')}${'='.repeat((4 - (segment.length % 4)) % 4)}`),
    ) as { perms: string[]; aud: string; iss: string; sub: string };
    expect(payload.perms).toEqual(['site:create']);
    expect(payload.aud).toBe('strata-cli');
    expect(payload.iss).toBe('strata:control');
    expect(payload.sub).toBe('op-1');
  });

  it('a live operator session answers /login with a code and no IdP call (the renewal path)', async () => {
    const sessionId = await createSession(env(), {
      sub: 'op-1',
      name: 'Op One',
      clearance: 1,
      perms: ['site:create', 'build:run'],
      refreshEnc: null,
      idTokenEnc: null,
      accessExp: now() + 300,
      expiresAt: now() + 3600,
    });
    let idpCalls = 0;
    vi.stubGlobal('fetch', async () => {
      idpCalls += 1;
      return new Response('{}', { status: 500 });
    });
    const challenge = await challengeOf(VERIFIER);
    const response = await request(
      `/_strata/c/login?code_challenge=${encodeURIComponent(challenge)}&redirect_uri=${encodeURIComponent(REDIRECT)}`,
      { headers: { cookie: `__Host-strata=${sessionId}` } },
    );
    expect(response.status).toBe(302);
    const loopback = new URL(response.headers.get('location') ?? '');
    expect(loopback.searchParams.get('code')).toBeTruthy();
    expect(idpCalls).toBe(0);
  });

  it('a role without an operators row mints nothing: /callback is 403, no session, no code', async () => {
    idp.sub = 'not-an-operator';
    const sessions = await countRows('sessions');
    const codes = await countRows('cli_codes');
    const challenge = await challengeOf(VERIFIER);
    const login = await request(
      `/_strata/c/login?code_challenge=${encodeURIComponent(challenge)}&redirect_uri=${encodeURIComponent(REDIRECT)}`,
    );
    const tx = cookieValue(login, '__Host-strata-tx');
    const authorize = new URL(login.headers.get('location') ?? '');
    const state = authorize.searchParams.get('state') ?? '';
    idp.nonce = authorize.searchParams.get('nonce') ?? undefined;
    const callback = await request(`/_strata/c/callback?code=idp-code&state=${encodeURIComponent(state)}`, {
      headers: { cookie: `__Host-strata-tx=${tx}` },
    });
    expect(callback.status).toBe(403);
    expect(cookieValue(callback, '__Host-strata')).toBeNull();
    expect(await countRows('sessions')).toBe(sessions);
    expect(await countRows('cli_codes')).toBe(codes);
  });
});

describe('K8: POST /_strata/c/logout is same-origin only', () => {
  it('a cross-origin POST is 403 and the session stays', async () => {
    const sessionId = await createSession(env(), {
      sub: 'op-1',
      name: 'Op One',
      clearance: 1,
      perms: [],
      refreshEnc: null,
      idTokenEnc: null,
      accessExp: now() + 300,
      expiresAt: now() + 3600,
    });
    const sessions = await countRows('sessions');
    const response = await request('/_strata/c/logout', {
      method: 'POST',
      headers: { origin: 'https://evil.example', cookie: `__Host-strata=${sessionId}` },
    });
    expect(response.status).toBe(403);
    expect(await countRows('sessions')).toBe(sessions);
  });

  it('a same-origin POST ends the session', async () => {
    const sessionId = await createSession(env(), {
      sub: 'op-1',
      name: 'Op One',
      clearance: 1,
      perms: [],
      refreshEnc: null,
      idTokenEnc: null,
      accessExp: now() + 300,
      expiresAt: now() + 3600,
    });
    const sessions = await countRows('sessions');
    const response = await request('/_strata/c/logout', {
      method: 'POST',
      headers: { origin: ORIGIN, cookie: `__Host-strata=${sessionId}` },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('set-cookie')).toContain('__Host-strata=;');
    expect(await countRows('sessions')).toBe(sessions - 1);
  });
});

describe('K8: logout behind the public origin (H1)', () => {
  const PUBLIC_ORIGIN = 'https://control.example.test';
  const INTERNAL_ORIGIN = 'http://control.test';

  async function liveSession(configured: ReturnType<typeof env>): Promise<string> {
    return createSession(configured, {
      sub: 'op-1',
      name: 'Op One',
      clearance: 1,
      perms: [],
      refreshEnc: null,
      idTokenEnc: null,
      accessExp: now() + 300,
      expiresAt: now() + 3600,
    });
  }

  function logout(origin: string, sessionId: string, configured: ReturnType<typeof env>): Promise<Response> {
    return worker.fetch(
      new Request(`${INTERNAL_ORIGIN}/_strata/c/logout`, {
        method: 'POST',
        headers: { origin, cookie: `__Host-strata=${sessionId}` },
      }),
      configured,
    );
  }

  it('a POST with the trusted public Origin ends the session and clears the cookie', async () => {
    const configured = { ...env(), STRATA_PUBLIC_ORIGIN: PUBLIC_ORIGIN } as unknown as ReturnType<typeof env>;
    const sessionId = await liveSession(configured);
    const sessions = await countRows('sessions');
    const response = await logout(PUBLIC_ORIGIN, sessionId, configured);
    expect(response.status).toBe(200);
    expect(response.headers.get('set-cookie')).toContain('__Host-strata=;');
    expect(await countRows('sessions')).toBe(sessions - 1);
  });

  it('the internal request origin is refused when a public origin is configured, and the session stays', async () => {
    const configured = { ...env(), STRATA_PUBLIC_ORIGIN: PUBLIC_ORIGIN } as unknown as ReturnType<typeof env>;
    const sessionId = await liveSession(configured);
    const sessions = await countRows('sessions');
    const response = await logout(INTERNAL_ORIGIN, sessionId, configured);
    expect(response.status).toBe(403);
    expect(await countRows('sessions')).toBe(sessions);
  });
});

describe('G6: STRATA_PUBLIC_ORIGIN is the trusted IdP-facing origin', () => {
  it('uses the configured public origin for the IdP redirect_uri and ignores forwarded headers', async () => {
    const configured = { ...env(), STRATA_PUBLIC_ORIGIN: 'https://control.example.test' } as unknown as ReturnType<
      typeof env
    >;
    const response = await worker.fetch(
      new Request(`${ORIGIN}/_strata/c/login`, {
        headers: { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'evil.example' },
      }),
      configured,
    );
    expect(response.status).toBe(302);
    const location = new URL(response.headers.get('location') ?? '');
    expect(location.searchParams.get('redirect_uri')).toBe(
      'https://control.example.test/_strata/c/callback',
    );
  });

  it('a malformed public origin is 503 on the sign-in routes', async () => {
    for (const value of [
      'https://control.example.test/path',
      'https://control.example.test/?q=1',
      'ftp://control.example.test',
    ]) {
      const malformed = { ...env(), STRATA_PUBLIC_ORIGIN: value } as unknown as ReturnType<typeof env>;
      const login = await worker.fetch(new Request(`${ORIGIN}/_strata/c/login`), malformed);
      expect(login.status).toBe(503);
      const callback = await worker.fetch(new Request(`${ORIGIN}/_strata/c/callback`), malformed);
      expect(callback.status).toBe(503);
      const logoutResponse = await worker.fetch(
        new Request(`${ORIGIN}/_strata/c/logout`, {
          method: 'POST',
          headers: { origin: 'https://evil.example' },
        }),
        malformed,
      );
      expect(logoutResponse.status).toBe(503);
    }
  });
});
