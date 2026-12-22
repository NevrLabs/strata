/**
 * R2 — the CLI's one-time codes (design v0.8 §3.1 550-551, L12 188; D4). A
 * code is 32 random bytes base64url, stored by sha256(code) with the PKCE
 * challenge it is bound to, the operator session that issued it, the sub and
 * the perms the bearer will carry. `spendCliCode` is one
 * `DELETE ... RETURNING`: the code is spent on every outcome.
 */
import { randomToken, sha256Hex } from '../../auth/cookies';
import { registryDb } from './db';
import { RegistryError, type Operator, type RegistryPerm } from './types';

/** Lane choice (D4): 300 s — RFC 8252's recommended maximum is 10 minutes. */
export const CLI_CODE_TTL_SECONDS = 300;

const PERMS: readonly RegistryPerm[] = ['site:create', 'site:admin', 'build:run'];

export interface IssueCliCodeInput {
  challenge: string;
  sessionIdHash: string;
  sub: string;
  perms: readonly RegistryPerm[];
  expiresAt: number;
}

export interface CliCodeRow {
  challenge: string;
  sub: string;
  perms_json: string;
  expires_at: number;
}

/** Returns the code's plaintext; only its SHA-256 is stored. */
export async function issueCliCode(_operator: Operator, input: IssueCliCodeInput): Promise<string> {
  if (typeof input.challenge !== 'string' || input.challenge === '') {
    throw new RegistryError(400, 'a CLI code needs a code_challenge');
  }
  if (typeof input.sub !== 'string' || input.sub === '') {
    throw new RegistryError(400, 'a CLI code needs a sub');
  }
  const code = randomToken(32);
  await registryDb()
    .prepare(
      `INSERT INTO cli_codes (code_hash, challenge, session_id_hash, sub, perms_json, expires_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      await sha256Hex(code),
      input.challenge,
      input.sessionIdHash,
      input.sub,
      JSON.stringify(input.perms),
      input.expiresAt,
    )
    .run();
  return code;
}

/**
 * D4: one statement — `DELETE ... RETURNING`. No row → null (an unknown or
 * already-spent code); an expired row comes back with its `expires_at` for the
 * caller to refuse — the code is gone either way.
 */
export async function spendCliCode(_operator: Operator, code: string): Promise<CliCodeRow | null> {
  const hash = await sha256Hex(code);
  const row = await registryDb()
    .prepare(
      `DELETE FROM cli_codes WHERE code_hash = ? RETURNING challenge, sub, perms_json, expires_at`,
    )
    .bind(hash)
    .first<CliCodeRow>();
  return row ?? null;
}

/** The row's perms as `RegistryPerm`s; an unknown string is refused (fail closed). */
export function cliCodePerms(row: Pick<CliCodeRow, 'perms_json'>): RegistryPerm[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(row.perms_json);
  } catch {
    throw new RegistryError(400, 'cli_codes.perms_json is not valid JSON');
  }
  if (!Array.isArray(parsed)) throw new RegistryError(400, 'cli_codes.perms_json must be an array');
  return parsed.map((value) => {
    if (typeof value !== 'string' || !PERMS.includes(value as RegistryPerm)) {
      throw new RegistryError(400, `unknown registry permission ${JSON.stringify(value)}`);
    }
    return value as RegistryPerm;
  });
}

/** D4 (probe P2 defect b): a read before the spend — the code is not spent on a wrong verifier. */
export async function peekCliCode(
  _operator: Operator,
  code: string,
): Promise<CliCodeRow | null> {
  const hash = await sha256Hex(code);
  const row = await registryDb()
    .prepare(`SELECT challenge, sub, perms_json, expires_at FROM cli_codes WHERE code_hash = ?`)
    .bind(hash)
    .first<CliCodeRow>();
  return row ?? null;
}
