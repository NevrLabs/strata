import { randomToken, sha256Hex } from './cookies';

/**
 * The one allowed D1 user outside `src/store/` (design K1): looks up a session
 * by hash before any Reader exists, and touches only the `sessions` table.
 */

export interface SessionRow {
  idHash: string;
  sub: string;
  name: string | null;
  clearance: number;
  perms: readonly string[];
  refreshEnc: string | null;
  idTokenEnc: string | null;
  accessExp: number;
  expiresAt: number;
}

export interface NewSession {
  sub: string;
  /** From the ID token at sign-in; absent for sessions older than migration 0007. */
  name?: string | null;
  clearance: number;
  perms: readonly string[];
  refreshEnc: string | null;
  idTokenEnc: string | null;
  accessExp: number;
  expiresAt: number;
}

export interface RefreshedSession {
  clearance: number;
  perms: readonly string[];
  refreshEnc: string;
  idTokenEnc: string;
  accessExp: number;
  expiresAt: number;
}

export const DAY = 24 * 60 * 60;
/** 30 days idle … */
export const SESSION_IDLE_SECONDS = 30 * DAY;
/** … but never past 90 days from sign-in. */
export const SESSION_MAX_SECONDS = 90 * DAY;

/** `env.DB` appears nowhere but here in src/auth (K1). */
export type SessionDb = { DB: D1Database };

interface Row {
  id_hash: string;
  sub: string;
  name: string | null;
  clearance: number;
  perms_json: string;
  refresh_enc: string | null;
  id_token_enc: string | null;
  access_exp: number;
  expires_at: number;
}

const COLUMNS = 'id_hash, sub, name, clearance, perms_json, refresh_enc, id_token_enc, access_exp, expires_at';

function parsePerms(json: string): string[] {
  try {
    const value: unknown = JSON.parse(json);
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

/** Returns the cookie value; only its SHA-256 is stored. */
export async function createSession(env: SessionDb, input: NewSession): Promise<string> {
  const id = randomToken(32);
  const idHash = await sha256Hex(id);
  await env.DB.prepare(
    `INSERT INTO sessions (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      idHash,
      input.sub,
      input.name ?? null,
      input.clearance,
      JSON.stringify(input.perms),
      input.refreshEnc,
      input.idTokenEnc,
      input.accessExp,
      input.expiresAt,
    )
    .run();
  return id;
}

export async function readSession(env: SessionDb, idHash: string): Promise<SessionRow | null> {
  const row = await env.DB.prepare(`SELECT ${COLUMNS} FROM sessions WHERE id_hash = ?`).bind(idHash).first<Row>();
  if (!row) return null;
  return {
    idHash: row.id_hash,
    sub: row.sub,
    name: row.name,
    clearance: row.clearance,
    perms: parsePerms(row.perms_json),
    refreshEnc: row.refresh_enc,
    idTokenEnc: row.id_token_enc,
    accessExp: row.access_exp,
    expiresAt: row.expires_at,
  };
}

export async function deleteSession(env: SessionDb, idHash: string): Promise<void> {
  await env.DB.prepare('DELETE FROM sessions WHERE id_hash = ?').bind(idHash).run();
}

/** Cross-isolate single-flight: true for the one caller that wins the lock. */
export async function claimRefreshLock(env: SessionDb, idHash: string, now: number, until: number): Promise<boolean> {
  const result = await env.DB.prepare(
    'UPDATE sessions SET refresh_lock_until = ? WHERE id_hash = ? AND (refresh_lock_until IS NULL OR refresh_lock_until < ?)',
  )
    .bind(until, idHash, now)
    .run();
  return (result.meta?.changes ?? 0) > 0;
}

export async function releaseRefreshLock(env: SessionDb, idHash: string): Promise<void> {
  await env.DB.prepare('UPDATE sessions SET refresh_lock_until = NULL WHERE id_hash = ?').bind(idHash).run();
}

export async function saveRefreshedSession(env: SessionDb, idHash: string, input: RefreshedSession): Promise<void> {
  await env.DB.prepare(
    `UPDATE sessions SET clearance = ?, perms_json = ?, refresh_enc = ?, id_token_enc = ?, access_exp = ?, expires_at = ?, refresh_lock_until = NULL
      WHERE id_hash = ?`,
  )
    .bind(
      input.clearance,
      JSON.stringify(input.perms),
      input.refreshEnc,
      input.idTokenEnc,
      input.accessExp,
      input.expiresAt,
      idHash,
    )
    .run();
}
