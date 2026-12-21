/**
 * R1 — the registry's `secrets` store (design v0.8 §3.3, L4, L14; K15, K16).
 * Sealed with AES-256-GCM (Web Crypto) under `STRATA_REGISTRY_KEY` (32 bytes,
 * base64): `v1:<base64url iv>:<base64url ciphertext+tag>`, a fresh 12-byte iv
 * per seal. No plaintext column; the plaintext leaves only as the argument to
 * `withSecret`'s callback. An unknown or revoked id is the one 404 (K15) — for
 * unknowns and revoked rows alike.
 */
import { env } from 'cloudflare:workers';

import { b64u, unb64u } from '../../auth/cookies';
import { registryAudit } from './audit';
import { registryDb } from './db';
import { RegistryError, type Operator, type RegistrySecretKind, type SecretRow } from './types';

const SECRET_COLUMNS = `id, site_id, project_id, kind, name, key_version, created_at,
  rotated_at, revoked_at`;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** L4: the key is 32 bytes written as base64; any other decoded length refuses. */
async function registryKey(): Promise<CryptoKey> {
  const configured = env.STRATA_REGISTRY_KEY;
  if (!configured) throw new RegistryError(500, 'STRATA_REGISTRY_KEY is not set');
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = unb64u(configured.trim());
  } catch {
    throw new RegistryError(500, 'STRATA_REGISTRY_KEY is not valid base64');
  }
  if (bytes.length !== 32) {
    throw new RegistryError(500, `STRATA_REGISTRY_KEY must decode to 32 bytes (got ${bytes.length})`);
  }
  return crypto.subtle.importKey('raw', bytes, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

/** L4: `v1:<base64url iv>:<base64url ciphertext+tag>`, fresh 12-byte iv. */
export async function sealSecret(_operator: Operator, plaintext: string): Promise<string> {
  const key = await registryKey();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoder.encode(plaintext)),
  );
  return `v1:${b64u(iv)}:${b64u(sealed)}`;
}

async function openSecret(ciphertext: string): Promise<string> {
  const parts = ciphertext.split(':');
  if (parts.length !== 3 || parts[0] !== 'v1') {
    throw new RegistryError(500, 'registry secret ciphertext is not v1');
  }
  const key = await registryKey();
  try {
    const iv = unb64u(parts[1]);
    const data = unb64u(parts[2]);
    const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, data);
    return decoder.decode(plaintext);
  } catch {
    throw new RegistryError(500, 'registry secret could not be unsealed');
  }
}

export interface PutSecretInput {
  site_id?: number | null;
  project_id?: number | null;
  kind: RegistrySecretKind;
  name: string;
  plaintext: string;
}

/** Seals, inserts, and batches `secret_rotate` naming kind and name, never the value. */
export async function putSecret(operator: Operator, input: PutSecretInput): Promise<SecretRow> {
  const db = registryDb();
  const ciphertext = await sealSecret(operator, input.plaintext);
  const insert = db
    .prepare(
      `INSERT INTO secrets (site_id, project_id, kind, name, ciphertext, key_version)
       VALUES (?, ?, ?, ?, ?, 1)
       RETURNING ${SECRET_COLUMNS}`,
    )
    .bind(
      input.site_id ?? null,
      input.project_id ?? null,
      input.kind,
      input.name,
      ciphertext,
    );
  const audit = registryAudit(db, {
    actor_sub: operator.sub,
    site_id: input.site_id ?? null,
    action: 'secret_rotate',
    status: 'ok',
    detail_json: { kind: input.kind, name: input.name, action: 'put' },
  });
  const results = await db.batch<SecretRow>([insert, audit]);
  return results[0].results[0];
}

interface SecretLookup {
  id: number;
  site_id: number | null;
  project_id: number | null;
  kind: RegistrySecretKind;
  name: string;
  revoked_at: string | null;
}

async function activeSecret(id: number): Promise<SecretLookup> {
  const row = await registryDb()
    .prepare(`SELECT id, site_id, project_id, kind, name, revoked_at FROM secrets WHERE id = ?`)
    .bind(id)
    .first<SecretLookup>();
  if (!row || row.revoked_at !== null) throw new RegistryError(404, `secret ${id} not found`);
  return row;
}

/** A new sealed row with `rotated_at`; the old row's `revoked_at` set; one batch + audit. */
export async function rotateSecret(operator: Operator, id: number, plaintext: string): Promise<SecretRow> {
  const db = registryDb();
  const current = await activeSecret(id);
  const ciphertext = await sealSecret(operator, plaintext);
  const insert = db
    .prepare(
      `INSERT INTO secrets (site_id, project_id, kind, name, ciphertext, key_version, rotated_at)
       VALUES (?, ?, ?, ?, ?, 1, datetime('now'))
       RETURNING ${SECRET_COLUMNS}`,
    )
    .bind(current.site_id, current.project_id, current.kind, current.name, ciphertext);
  const revoke = db
    .prepare(`UPDATE secrets SET revoked_at = datetime('now') WHERE id = ? AND revoked_at IS NULL`)
    .bind(id);
  const audit = registryAudit(db, {
    actor_sub: operator.sub,
    site_id: current.site_id,
    action: 'secret_rotate',
    status: 'ok',
    detail_json: { kind: current.kind, name: current.name, action: 'rotate', rotated_from: id },
  });
  const results = await db.batch<SecretRow>([insert, revoke, audit]);
  return results[0].results[0];
}

export async function revokeSecret(operator: Operator, id: number): Promise<void> {
  const db = registryDb();
  const current = await activeSecret(id);
  const revoke = db
    .prepare(`UPDATE secrets SET revoked_at = datetime('now') WHERE id = ? AND revoked_at IS NULL`)
    .bind(id);
  const audit = registryAudit(db, {
    actor_sub: operator.sub,
    site_id: current.site_id,
    action: 'secret_rotate',
    status: 'ok',
    detail_json: { kind: current.kind, name: current.name, action: 'revoke' },
  });
  await db.batch([revoke, audit]);
}

/** Names and dates only: the returned shape carries no ciphertext (K16). */
export async function listSecrets(operator: Operator, siteId: number): Promise<SecretRow[]> {
  const { results } = await registryDb()
    .prepare(
      `SELECT ${SECRET_COLUMNS} FROM secrets WHERE site_id = ? AND revoked_at IS NULL ORDER BY id`,
    )
    .bind(siteId)
    .all<SecretRow>();
  return results;
}

/**
 * L4/L14: the one unsealing export. The plaintext exists only inside the
 * callback's invocation and is never returned by this function by itself.
 */
export async function withSecret<T>(
  operator: Operator,
  id: number,
  use: (plaintext: string) => Promise<T> | T,
): Promise<T> {
  const row = await registryDb()
    .prepare(`SELECT ciphertext FROM secrets WHERE id = ? AND revoked_at IS NULL`)
    .bind(id)
    .first<{ ciphertext: string }>();
  if (!row) throw new RegistryError(404, `secret ${id} not found`);
  const plaintext = await openSecret(row.ciphertext);
  return await use(plaintext);
}
