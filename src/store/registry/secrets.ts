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
import { registryDb } from './db';
import {
  RegistryError,
  translateConflict,
  type Operator,
  type RegistrySecretKind,
  type SecretRow,
} from './types';

const SECRET_COLUMNS = `id, site_id, project_id, kind, name, key_version, created_at,
  rotated_at, revoked_at`;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** ISO `YYYY-MM-DD HH:MM:SS` computed once in the store and bound into a batch. */
const nowIso = (): string => new Date().toISOString().slice(0, 19).replace('T', ' ');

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
  const projectId = input.project_id ?? null;
  const requestedSite = input.site_id ?? null;
  let siteId = requestedSite;
  if (input.kind === 'github_pull') {
    if (projectId === null) {
      throw new RegistryError(400, 'a github_pull secret requires an owning project');
    }
    const owner = await db
      .prepare(`SELECT site_id FROM projects WHERE id = ?`)
      .bind(projectId)
      .first<{ site_id: number }>();
    if (!owner) throw new RegistryError(400, `project ${projectId} not found`);
    if (requestedSite !== null && requestedSite !== owner.site_id) {
      throw new RegistryError(400, `project ${projectId} is not on site ${requestedSite}`);
    }
    siteId = owner.site_id;
  }
  const ciphertext = await sealSecret(operator, input.plaintext);
  const insert =
    input.kind === 'github_pull'
      ? db
          .prepare(
            `INSERT INTO secrets (site_id, project_id, kind, name, ciphertext, key_version)
             SELECT p.site_id, p.id, 'github_pull', ?, ?, 1 FROM projects p WHERE p.id = ?
             RETURNING ${SECRET_COLUMNS}`,
          )
          .bind(input.name, ciphertext, projectId)
      : db
          .prepare(
            `INSERT INTO secrets (site_id, project_id, kind, name, ciphertext, key_version)
             SELECT ?, ?, ?, ?, ?, 1
             WHERE ? IS NULL OR (SELECT site_id FROM projects WHERE id = ?) = ?
             RETURNING ${SECRET_COLUMNS}`,
          )
          .bind(
            requestedSite,
            projectId,
            input.kind,
            input.name,
            ciphertext,
            projectId,
            projectId,
            requestedSite,
          );
  const audit = db
    .prepare(
      `INSERT INTO registry_audit (actor_sub, site_id, action, status, detail_json)
       SELECT ?, ?, 'secret_rotate', 'ok', ?
       WHERE EXISTS (SELECT 1 FROM secrets WHERE ciphertext = ?)`,
    )
    .bind(
      operator.sub,
      siteId,
      JSON.stringify({ kind: input.kind, name: input.name, action: 'put' }),
      ciphertext,
    );
  const results = await db
    .batch<SecretRow>([insert, audit])
    .catch((error: unknown): never =>
      translateConflict(error, `an active ${input.kind} secret already exists for this site or project`),
    );
  const row = results[0].results[0];
  if (!row) {
    throw new RegistryError(
      400,
      input.kind === 'github_pull'
        ? `project ${projectId} not found`
        : `project ${projectId} is not on site ${requestedSite}`,
    );
  }
  return row;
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

/**
 * A revoke writes a marker unique to its call into the row's `ciphertext`: the
 * sealed value of a revoked credential is destroyed (nothing is left to
 * unseal), and the writes that depend on this revoke gate on the marker, not
 * on `revoked_at` — two calls in one second share a timestamp, never a marker.
 */
const revokeMarker = (): string =>
  `revoked:${b64u(crypto.getRandomValues(new Uint8Array(16)))}`;

/**
 * Revoke-first (F1): one batch — the revoke stamps its marker, and the
 * successor, the linked pull source's retarget and the audit are gated on it.
 * A racing revoke or rotation leaves another call's marker (or the original
 * ciphertext), so a lost race writes nothing and answers 404, whatever the
 * instants (K12: no success row for a transition this call did not make).
 */
export async function rotateSecret(operator: Operator, id: number, plaintext: string): Promise<SecretRow> {
  const db = registryDb();
  const current = await activeSecret(id);
  const ciphertext = await sealSecret(operator, plaintext);
  const at = nowIso();
  const marker = revokeMarker();
  const revoke = db
    .prepare(`UPDATE secrets SET revoked_at = ?, ciphertext = ? WHERE id = ? AND revoked_at IS NULL`)
    .bind(at, marker, id);
  const insert = db
    .prepare(
      `INSERT INTO secrets (site_id, project_id, kind, name, ciphertext, key_version, rotated_at)
       SELECT site_id, project_id, kind, name, ?, 1, ?
       FROM secrets WHERE id = ? AND ciphertext = ?
       RETURNING ${SECRET_COLUMNS}`,
    )
    .bind(ciphertext, at, id, marker);
  const retarget = db
    .prepare(
      `UPDATE sources SET credential_id = (SELECT id FROM secrets WHERE ciphertext = ?)
       WHERE credential_id = ? AND EXISTS (SELECT 1 FROM secrets WHERE ciphertext = ?)`,
    )
    .bind(ciphertext, id, ciphertext);
  const audit = db
    .prepare(
      `INSERT INTO registry_audit (actor_sub, site_id, action, status, detail_json)
       SELECT ?, ?, 'secret_rotate', 'ok', ?
       WHERE EXISTS (SELECT 1 FROM secrets WHERE ciphertext = ?)`,
    )
    .bind(
      operator.sub,
      current.site_id,
      JSON.stringify({ kind: current.kind, name: current.name, action: 'rotate', rotated_from: id }),
      ciphertext,
    );
  const results = await db
    .batch<SecretRow>([revoke, insert, retarget, audit])
    .catch((error: unknown): never =>
      translateConflict(error, `secret ${id} was already rotated or revoked`),
    );
  // K15's one-404 rule: a lost race means the id is revoked, and an unknown or
  // revoked id answers the same 404 as the pre-read — never a 409 that would
  // tell the caller the id existed.
  if (results[0].meta.changes !== 1) {
    throw new RegistryError(404, `secret ${id} not found`);
  }
  const row = results[1].results[0];
  if (!row) throw new RegistryError(404, `secret ${id} not found`);
  return row;
}

/**
 * Revoke-first (F1): the revoke stamps its marker, and the linked source
 * cleared and the audit are gated on it in one batch; a lost race (another
 * revoke or a rotation won, whatever the instant) answers 404 and writes
 * nothing — no success row for a transition this call did not make.
 */
export async function revokeSecret(operator: Operator, id: number): Promise<void> {
  const db = registryDb();
  const current = await activeSecret(id);
  const at = nowIso();
  const marker = revokeMarker();
  const revoke = db
    .prepare(`UPDATE secrets SET revoked_at = ?, ciphertext = ? WHERE id = ? AND revoked_at IS NULL`)
    .bind(at, marker, id);
  const clear = db
    .prepare(
      `UPDATE sources SET credential_id = NULL
       WHERE credential_id = ? AND EXISTS (SELECT 1 FROM secrets WHERE id = ? AND ciphertext = ?)`,
    )
    .bind(id, id, marker);
  const audit = db
    .prepare(
      `INSERT INTO registry_audit (actor_sub, site_id, action, status, detail_json)
       SELECT ?, ?, 'secret_rotate', 'ok', ?
       WHERE EXISTS (SELECT 1 FROM secrets WHERE id = ? AND ciphertext = ?)`,
    )
    .bind(
      operator.sub,
      current.site_id,
      JSON.stringify({ kind: current.kind, name: current.name, action: 'revoke' }),
      id,
      marker,
    );
  const results = await db.batch([revoke, clear, audit]);
  if (results[0].meta.changes !== 1) throw new RegistryError(404, `secret ${id} not found`);
}

/**
 * Ids, kind, name, key version and dates only: the returned shape carries no
 * ciphertext (K16).
 */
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
