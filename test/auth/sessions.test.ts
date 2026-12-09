import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { refreshNow, resolveReader } from '../../src/auth';
import { seal } from '../../src/auth/cookies';
import type { AuthEnv } from '../../src/auth/config';
import { DAY, createSession } from '../../src/auth/sessions';
import { FakeD1 } from './fake-d1';
import { FakeIdp } from './fake-idp';

let counter = 0;
let idp: FakeIdp;
let fake: FakeD1;
let env: AuthEnv;

const secret = 'session-secret-that-is-at-least-32-chars';
const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
const now = (): number => Math.floor(Date.now() / 1000);
const withCookie = (id: string): Request =>
  new Request('https://wiki.test/docs/x', { headers: { cookie: `__Host-strata=${id}` } });

beforeEach(async () => {
  const issuer = `https://idp-${(counter += 1)}.test`;
  idp = await FakeIdp.create(issuer);
  idp.roles = {
    'strata:clearance:confidential': { 'org-1': 'example.com' },
    'strata:page:write': { 'org-1': 'example.com' },
  };
  idp.install();
  fake = new FakeD1();
  env = {
    DB: fake as unknown as D1Database,
    OIDC_ISSUER: issuer,
    OIDC_CLIENT_ID: idp.clientId,
    OIDC_CLIENT_SECRET: 'client-secret',
    SESSION_SECRET: secret,
  };
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function expiredSession(): Promise<string> {
  const at = now();
  return createSession(env, {
    sub: 'user-1',
    clearance: 1,
    perms: [],
    refreshEnc: await seal(secret, { refresh_token: 'refresh-1', deadline: at + 90 * DAY }),
    idTokenEnc: null,
    accessExp: at - 1,
    expiresAt: at + 10 * DAY,
  });
}

describe('refresh single-flight (K6)', () => {
  it('5 parallel requests at expiry make exactly one token call', async () => {
    const id = await expiredSession();

    const readers = await Promise.all(
      Array.from({ length: 5 }, () => resolveReader(withCookie(id), env, ctx)),
    );

    expect(idp.tokenCalls).toBe(1);
    for (const reader of readers) {
      expect(reader).toMatchObject({ kind: 'user', sub: 'user-1', clearance: 3 });
      expect(reader.perms).toContain('page:write');
    }

    const row = [...fake.rows.values()][0];
    expect(row.access_exp).toBeGreaterThan(now());
    expect(row.refresh_enc).not.toBeNull();
  });

  it('does not call the IdP while the access token is live', async () => {
    const at = now();
    const id = await createSession(env, {
      sub: 'user-1',
      clearance: 3,
      perms: [],
      refreshEnc: null,
      idTokenEnc: null,
      accessExp: at + 300,
      expiresAt: at + 10 * DAY,
    });

    const reader = await resolveReader(withCookie(id), env, ctx);
    expect(reader).toMatchObject({ kind: 'user', clearance: 3 });
    expect(idp.tokenCalls).toBe(0);
  });

  it('carries the session name to the reader, and null for a session without one', async () => {
    const at = now();
    const session = (name?: string): Promise<string> =>
      createSession(env, {
        sub: 'user-1',
        name,
        clearance: 1,
        perms: [],
        refreshEnc: null,
        idTokenEnc: null,
        accessExp: at + 300,
        expiresAt: at + 10 * DAY,
      });

    expect(await resolveReader(withCookie(await session('Ada Lovelace')), env, ctx)).toMatchObject({
      sub: 'user-1',
      name: 'Ada Lovelace',
    });
    expect((await resolveReader(withCookie(await session()), env, ctx)).name).toBeNull();
  });

  it('invalid_grant deletes the session and drops the reader to anonymous', async () => {
    idp.onToken = async () =>
      new Response(JSON.stringify({ error: 'invalid_grant' }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      });
    const id = await expiredSession();

    const reader = await resolveReader(withCookie(id), env, ctx);

    expect(reader.kind).toBe('anonymous');
    expect(idp.tokenCalls).toBe(1);
    expect(fake.rows.size).toBe(0);
  });
  it('the D1 lock alone serialises refresh across isolates (two module instances)', async () => {
    const id = await expiredSession();
    // A second isolate has its own in-memory single-flight map: only the D1 lock can serialise it.
    vi.resetModules();
    const other = await import('../../src/auth');
    const [a, b] = await Promise.all([
      resolveReader(withCookie(id), env, ctx),
      other.resolveReader(withCookie(id), env, ctx),
    ]);
    expect(idp.tokenCalls).toBe(1);
    expect(a.kind).toBe('user');
    expect(b.kind).toBe('user');
  });

  it('a forced refresh behind a held lock fails closed, even when the access token is live (§6, F9)', async () => {
    const at = now();
    const id = await createSession(env, {
      sub: 'user-1',
      clearance: 3,
      perms: ['page:write', 'page:classify'],
      refreshEnc: await seal(secret, { refresh_token: 'refresh-1', deadline: at + 90 * DAY }),
      idTokenEnc: null,
      accessExp: at + 300,
      expiresAt: at + 10 * DAY,
    });
    // Another isolate is mid-refresh and never finishes: the row stays as it was.
    [...fake.rows.values()][0].refresh_lock_until = at + 60;

    // Without the `refreshEnc` comparison the waiter would return this live row as
    // "fresh" and the level drop would pass on a stale clearance.
    const reader = await refreshNow(withCookie(id), env);

    expect(reader.kind).toBe('anonymous');
    expect(idp.tokenCalls).toBe(0);
  });

  it('a refreshed ID token for a different sub is refused (session not hijacked)', async () => {
    const id = await expiredSession();
    idp.sub = 'someone-else';
    const reader = await resolveReader(withCookie(id), env, ctx);
    expect(reader.kind).toBe('anonymous');
  });
});
