import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resolveReader } from '../../src/auth';
import { verifyBearer } from '../../src/auth/bearer';
import type { AuthEnv } from '../../src/auth/config';
import { FakeD1 } from './fake-d1';
import { FakeIdp } from './fake-idp';

let counter = 0;
let idp: FakeIdp;
let issuer: string;
let env: AuthEnv;

const AGENT_CLIENT = 'agent-cli';
const AGENT_AUD = 'project-1';

/** Fixed clock: time-boundary cases must not flake across a second tick (F7). */
const NOW = 1_800_000_000;
const now = (): number => NOW;
const request = (token: string): Request =>
  new Request('https://wiki.test/_strata/api/pages', { headers: { authorization: `Bearer ${token}` } });
const verify = async (token: string) => verifyBearer(request(token), env);

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW * 1000);
  issuer = `https://idp-${(counter += 1)}.test`;
  idp = await FakeIdp.create(issuer);
  idp.install();
  env = {
    DB: new FakeD1() as unknown as D1Database,
    OIDC_ISSUER: issuer,
    OIDC_CLIENT_ID: idp.clientId,
    OIDC_CLIENT_SECRET: 'client-secret',
    OIDC_PROJECT_ID: AGENT_AUD,
    OIDC_AGENT_CLIENT_IDS: AGENT_CLIENT,
    SESSION_SECRET: 'session-secret-that-is-at-least-32-chars',
  };
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const claims = (patch: Record<string, unknown> = {}): Record<string, unknown> => ({
  iss: issuer,
  aud: [AGENT_AUD],
  client_id: AGENT_CLIENT,
  sub: 'user-1',
  exp: now() + 300,
  nbf: now() - 5,
  iat: now() - 5,
  'urn:zitadel:iam:org:project:roles': { 'strata:clearance:confidential': { 'org-1': 'example.com' } },
  ...patch,
});

describe('bearer verification', () => {
  it('accepts an agent access token and maps clearance and permissions', async () => {
    const reader = await verify(await idp.sign(claims()));
    expect(reader).toMatchObject({ kind: 'agent', sub: 'user-1', clearance: 3 });
  });

  it('accepts a string aud and azp in place of client_id', async () => {
    const reader = await verify(await idp.sign(claims({ aud: AGENT_AUD, client_id: undefined, azp: AGENT_CLIENT })));
    expect(reader.kind).toBe('agent');
  });

  it('caps a top-level user at one level below the top', async () => {
    const roles = { 'strata:clearance:restricted': { 'org-1': 'example.com' } };
    const reader = await verify(await idp.sign(claims({ 'urn:zitadel:iam:org:project:roles': roles })));
    expect(reader.clearance).toBe(3);
  });

  it('accepts exp and nbf 29 s outside the clock (30 s tolerance)', async () => {
    expect((await verify(await idp.sign(claims({ exp: now() - 29 })))).kind).toBe('agent');
    expect((await verify(await idp.sign(claims({ nbf: now() + 29 })))).kind).toBe('agent');
  });

  it('rejects every bearer when no agent clients are configured', async () => {
    env.OIDC_AGENT_CLIENT_IDS = '';
    await expect(verify(await idp.sign(claims()))).rejects.toThrow('bearer: agents not configured');
  });

  it('never accepts the wiki client itself, even if listed as an agent client', async () => {
    env.OIDC_AGENT_CLIENT_IDS = `${idp.clientId},${AGENT_CLIENT}`;
    const token = await idp.sign(claims({ client_id: idp.clientId }));
    await expect(verify(token)).rejects.toThrow('bearer: client not allowed');
  });

  it('resolveReader ignores a verifying bearer outside the API scope (K7, F1)', async () => {
    const token = await idp.sign(claims());
    const headers = { authorization: ['Bearer', token].join(' ') };
    const ctx = { waitUntil() {} } as unknown as ExecutionContext;

    // Control: the same token on an API path is an agent...
    const api = await resolveReader(new Request('https://wiki.test/_strata/api/pages', { headers }), env, ctx);
    expect(api.kind).toBe('agent');
    // ...and on an editor path it is not: the reader comes from the cookie, so anonymous here.
    const edit = await resolveReader(new Request('https://wiki.test/_strata/edit/write/x', { headers }), env, ctx);
    expect(edit.kind).toBe('anonymous');
  });

  it('resolveReader drops a bad bearer to anonymous instead of throwing', async () => {
    const token = await idp.sign(claims({ iss: 'https://evil.test' }));
    const reader = await resolveReader(request(token), env, { waitUntil() {} } as unknown as ExecutionContext);
    expect(reader.kind).toBe('anonymous');
  });
});

interface Bad {
  name: string;
  /** The rejection this case must produce; a different reason means the control under test did not fire. */
  reason: string | RegExp;
  make: () => Promise<string>;
}

const raw = (payload: string): Promise<string> => idp.signPayload(payload);
const base = (): string => `"iss":"${issuer}","aud":["${AGENT_AUD}"],"client_id":"${AGENT_CLIENT}","sub":"user-1"`;

const bad: Bad[] = [
  { name: 'a bad typ', reason: 'bearer: bad typ', make: async () => idp.signPayload(JSON.stringify(claims()), { typ: 'id+jwt' }) },
  {
    name: 'an alg that is not allowed',
    reason: 'bearer: alg not allowed',
    make: async () => FakeIdp.replaceHeader(await idp.sign(claims()), { alg: 'HS256', kid: 'key-1', typ: 'at+jwt' }),
  },
  {
    name: 'an alg that differs from the JWK alg',
    reason: 'bearer: alg does not match the JWK',
    make: async () => {
      idp.jwk = { ...idp.jwk, alg: 'RS512' };
      return idp.sign(claims());
    },
  },
  {
    name: 'an unknown kid',
    reason: 'bearer: unknown kid',
    make: async () => FakeIdp.replaceHeader(await idp.sign(claims()), { alg: 'RS256', kid: 'other', typ: 'at+jwt' }),
  },
  {
    name: 'a bad signature',
    reason: /signature/i,
    make: async () => {
      const parts = (await idp.sign(claims())).split('.');
      parts[2] = `${parts[2].slice(0, -4)}AAAA`;
      return parts.join('.');
    },
  },
  { name: 'a wrong iss', reason: 'bearer: wrong iss', make: async () => idp.sign(claims({ iss: 'https://evil.test' })) },
  { name: 'an aud miss', reason: 'bearer: aud miss', make: async () => idp.sign(claims({ aud: ['other-project'] })) },
  {
    name: 'an ID token for the wiki client (aud = wiki client id)',
    reason: 'bearer: aud miss',
    make: async () => idp.sign(claims({ aud: [idp.clientId], client_id: undefined, azp: idp.clientId })),
  },
  {
    name: 'a token from a client that is not an agent client (machine token without gty)',
    reason: 'bearer: client not allowed',
    make: async () => idp.sign(claims({ client_id: 'some-service' })),
  },
  { name: 'a token with no client_id or azp', reason: 'bearer: client not allowed', make: async () => idp.sign(claims({ client_id: undefined })) },
  { name: 'an ID token marker (nonce)', reason: 'bearer: id token', make: async () => idp.sign(claims({ nonce: 'n' })) },
  { name: 'an ID token marker (at_hash)', reason: 'bearer: id token', make: async () => idp.sign(claims({ at_hash: 'h' })) },
  { name: 'exp 31 s in the past', reason: /exp/, make: async () => idp.sign(claims({ exp: now() - 31 })) },
  { name: 'nbf 31 s in the future', reason: /nbf/, make: async () => idp.sign(claims({ nbf: now() + 31 })) },
  { name: 'an act claim', reason: 'bearer: act present', make: async () => idp.sign(claims({ act: { sub: 'actor' } })) },
  { name: 'a cnf claim', reason: 'bearer: cnf present', make: async () => idp.sign(claims({ cnf: { jkt: 'thumb' } })) },
  { name: 'any nv_crit', reason: 'bearer: nv_crit present', make: async () => idp.sign(claims({ nv_crit: ['x'] })) },
  { name: 'a machine (client_credentials) gty', reason: 'bearer: machine token', make: async () => idp.sign(claims({ gty: 'client_credentials' })) },
  { name: 'a missing sub', reason: 'bearer: bad sub', make: async () => idp.sign(claims({ sub: undefined })) },
  { name: 'a null sub', reason: 'bearer: bad sub', make: async () => idp.sign(claims({ sub: null })) },
  { name: 'a string exp', reason: 'bearer: bad exp', make: async () => idp.sign(claims({ exp: String(now() + 300) })) },
  { name: 'a numeric aud', reason: 'bearer: bad aud', make: async () => idp.sign(claims({ aud: 5 })) },
  {
    name: 'a duplicate JSON member',
    reason: 'strict JSON: duplicate member exp',
    make: async () => raw(`{${base()},"exp":${now() + 300},"exp":${now() + 300}}`),
  },
  {
    name: 'a leading-zero integer',
    reason: 'strict JSON',
    make: async () => raw(`{${base()},"exp":0${now() + 300}}`),
  },
  {
    name: 'a float literal for a valid exp',
    reason: 'strict JSON: non-integer literal for exp',
    make: async () => raw(`{${base()},"exp":${now() + 300}.0}`),
  },
  {
    name: 'an exponent literal for a valid (future) exp',
    reason: 'strict JSON: non-integer literal for exp',
    make: async () => raw(`{${base()},"exp":1.9e9}`),
  },
];

describe('K11 bearer rejection table (each case asserts its own reason)', () => {
  for (const { name, reason, make } of bad) {
    it(`rejects ${name}`, async () => {
      await expect(verify(await make())).rejects.toThrow(reason);
    });
  }
});
