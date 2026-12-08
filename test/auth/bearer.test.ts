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

const now = (): number => Math.floor(Date.now() / 1000);
const request = (token: string): Request =>
  new Request('https://wiki.test/_strata/api/pages', { headers: { authorization: `Bearer ${token}` } });
const verify = async (token: string) => verifyBearer(request(token), env);

beforeEach(async () => {
  issuer = `https://idp-${(counter += 1)}.test`;
  idp = await FakeIdp.create(issuer);
  idp.install();
  env = {
    DB: new FakeD1() as unknown as D1Database,
    OIDC_ISSUER: issuer,
    OIDC_CLIENT_ID: idp.clientId,
    OIDC_CLIENT_SECRET: 'client-secret',
    SESSION_SECRET: 'session-secret',
  };
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const claims = (patch: Record<string, unknown> = {}): Record<string, unknown> => ({
  iss: issuer,
  aud: [idp.clientId],
  sub: 'user-1',
  exp: now() + 300,
  nbf: now() - 5,
  iat: now() - 5,
  'urn:zitadel:iam:org:project:roles': { 'strata:clearance:confidential': { 'org-1': 'example.com' } },
  ...patch,
});

describe('bearer verification', () => {
  it('accepts a user token and maps clearance and permissions', async () => {
    const reader = await verify(await idp.sign(claims()));
    expect(reader).toMatchObject({ kind: 'agent', sub: 'user-1', clearance: 3 });
  });

  it('accepts a string aud', async () => {
    const reader = await verify(await idp.sign(claims({ aud: idp.clientId })));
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

  it('resolveReader drops a bad bearer to anonymous instead of throwing', async () => {
    const token = await idp.sign(claims({ iss: 'https://evil.test' }));
    const reader = await resolveReader(request(token), env, { waitUntil() {} } as unknown as ExecutionContext);
    expect(reader.kind).toBe('anonymous');
  });
});

interface Bad {
  name: string;
  make: () => Promise<string>;
}

const bad: Bad[] = [
  { name: 'a bad typ', make: async () => idp.signPayload(JSON.stringify(claims()), { typ: 'id+jwt' }) },
  {
    name: 'an alg that is not allowed',
    make: async () => FakeIdp.replaceHeader(await idp.sign(claims()), { alg: 'HS256', kid: 'key-1', typ: 'at+jwt' }),
  },
  {
    name: 'an alg that differs from the JWK alg',
    make: async () => {
      idp.jwk = { ...idp.jwk, alg: 'RS512' };
      return idp.sign(claims());
    },
  },
  {
    name: 'an unknown kid',
    make: async () => FakeIdp.replaceHeader(await idp.sign(claims()), { alg: 'RS256', kid: 'other', typ: 'at+jwt' }),
  },
  {
    name: 'a bad signature',
    make: async () => {
      const parts = (await idp.sign(claims())).split('.');
      parts[2] = `${parts[2].slice(0, -4)}AAAA`;
      return parts.join('.');
    },
  },
  { name: 'a wrong iss', make: async () => idp.sign(claims({ iss: 'https://evil.test' })) },
  { name: 'an aud miss', make: async () => idp.sign(claims({ aud: ['other-client'] })) },
  { name: 'exp 31 s in the past', make: async () => idp.sign(claims({ exp: now() - 31 })) },
  { name: 'nbf 31 s in the future', make: async () => idp.sign(claims({ nbf: now() + 31 })) },
  { name: 'an act claim', make: async () => idp.sign(claims({ act: { sub: 'actor' } })) },
  { name: 'a cnf claim', make: async () => idp.sign(claims({ cnf: { jkt: 'thumb' } })) },
  { name: 'any nv_crit', make: async () => idp.sign(claims({ nv_crit: ['nonce'] })) },
  { name: 'a machine (client_credentials) token', make: async () => idp.sign(claims({ gty: 'client_credentials' })) },
  { name: 'a missing sub', make: async () => idp.sign(claims({ sub: undefined })) },
  { name: 'a null sub', make: async () => idp.sign(claims({ sub: null })) },
  { name: 'a string exp', make: async () => idp.sign(claims({ exp: String(now() + 300) })) },
  { name: 'a numeric aud', make: async () => idp.sign(claims({ aud: 5 })) },
  {
    name: 'a duplicate JSON member',
    make: async () => {
      const exp = now() + 300;
      return idp.signPayload(
        `{"iss":"${issuer}","aud":["${idp.clientId}"],"sub":"user-1","exp":${exp},"exp":${exp}}`,
      );
    },
  },
  {
    name: 'a leading-zero integer',
    make: async () => {
      const exp = now() + 300;
      return idp.signPayload(`{"iss":"${issuer}","aud":["${idp.clientId}"],"sub":"user-1","exp":0${exp}}`);
    },
  },
  {
    name: 'a float literal for exp',
    make: async () => {
      const exp = now() + 300;
      return idp.signPayload(`{"iss":"${issuer}","aud":["${idp.clientId}"],"sub":"user-1","exp":${exp}.0}`);
    },
  },
  {
    name: 'an exponent literal for exp',
    make: async () => {
      return idp.signPayload(`{"iss":"${issuer}","aud":["${idp.clientId}"],"sub":"user-1","exp":1e3}`);
    },
  },
];

for (const { name, make } of bad) {
  it(`rejects ${name}`, async () => {
    await expect(verify(await make())).rejects.toThrow();
  });
}
