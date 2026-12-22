/**
 * R2 — L12/D4: the CLI's one-time codes in the registry store. The code is
 * stored by sha256(code) (the plaintext is never a column); `spendCliCode` is
 * one `DELETE ... RETURNING` — a replay returns null.
 */
import { describe, expect, it } from 'vitest';

import { sha256Hex } from '../../src/auth/cookies';
import { cliCodePerms, issueCliCode, spendCliCode } from '../../src/store/registry/cli-codes';
import { RegistryError, systemActor } from '../../src/store/registry/types';
import { failure, one, rows } from './helpers';

describe('cli_codes store (L12, D4)', () => {
  it('issueCliCode stores sha256(code) with its challenge, session, sub, perms and expiry — never the code', async () => {
    const code = await issueCliCode(systemActor, {
      challenge: 'challenge-store-1',
      sessionIdHash: 'session-hash-1',
      sub: 'op-1',
      perms: ['site:create', 'build:run'],
      expiresAt: 1234567890,
    });
    expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const hash = await sha256Hex(code);
    const stored = await one<{
      code_hash: string;
      challenge: string;
      session_id_hash: string;
      sub: string;
      perms_json: string;
      expires_at: number;
    }>(`SELECT code_hash, challenge, session_id_hash, sub, perms_json, expires_at FROM cli_codes WHERE code_hash = ?`, hash);
    expect(stored).not.toBeNull();
    expect(stored).toMatchObject({
      code_hash: hash,
      challenge: 'challenge-store-1',
      session_id_hash: 'session-hash-1',
      sub: 'op-1',
      expires_at: 1234567890,
    });
    expect(stored?.code_hash).not.toBe(code);
    expect(JSON.stringify(stored)).not.toContain(code);
    expect(cliCodePerms(stored!)).toEqual(['site:create', 'build:run']);
  });

  it('spendCliCode returns the row once and deletes it: a replay is null', async () => {
    const code = await issueCliCode(systemActor, {
      challenge: 'challenge-store-2',
      sessionIdHash: 'session-hash-2',
      sub: 'op-2',
      perms: ['site:admin'],
      expiresAt: 1234567890,
    });
    const spent = await spendCliCode(systemActor, code);
    expect(spent).toMatchObject({ challenge: 'challenge-store-2', sub: 'op-2', expires_at: 1234567890 });
    expect(cliCodePerms(spent!)).toEqual(['site:admin']);
    expect(await spendCliCode(systemActor, code)).toBeNull();
    expect(await one(`SELECT code_hash FROM cli_codes WHERE code_hash = ?`, await sha256Hex(code))).toBeNull();
  });

  it('spendCliCode of an unknown code is null and writes nothing', async () => {
    const before = (await rows(`SELECT code_hash FROM cli_codes`)).length;
    expect(await spendCliCode(systemActor, 'no-such-code')).toBeNull();
    expect((await rows(`SELECT code_hash FROM cli_codes`)).length).toBe(before);
  });

  it('issueCliCode refuses an empty challenge or sub with 400', async () => {
    const emptyChallenge = await failure(
      issueCliCode(systemActor, {
        challenge: '',
        sessionIdHash: 's',
        sub: 'op-1',
        perms: [],
        expiresAt: 1,
      }),
    );
    expect(emptyChallenge).toBeInstanceOf(RegistryError);
    expect((emptyChallenge as RegistryError).status).toBe(400);
    const emptySub = await failure(
      issueCliCode(systemActor, { challenge: 'c', sessionIdHash: 's', sub: '', perms: [], expiresAt: 1 }),
    );
    expect((emptySub as RegistryError).status).toBe(400);
  });

  it('cliCodePerms refuses a row whose perms_json is not a JSON array of the three registry permissions', () => {
    expect(() => cliCodePerms({ perms_json: 'not json' })).toThrow(RegistryError);
    expect(() => cliCodePerms({ perms_json: '{"site:create":true}' })).toThrow(RegistryError);
    expect(() => cliCodePerms({ perms_json: '["page:write"]' })).toThrow(RegistryError);
    expect(cliCodePerms({ perms_json: '[]' })).toEqual([]);
  });
});
