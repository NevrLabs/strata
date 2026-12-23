/**
 * R3 — the registry writes behind §3.2's Bun provisioning procedure (design
 * v0.8 §3.2, §4.1, §4.3; K12, K16). Every step's receipt is a `site_provision`
 * row in `registry_audit` (ids, paths and an error category only — never a
 * secret); the `sites` row is written last, in one atomic batch with its
 * sealed `site_operator` and `oidc_client` secrets, so a failed step leaves no
 * half-registered site and no token hash.
 */
import { sha256Hex } from '../../auth/cookies';
import { registryAudit } from './audit';
import { registryDb } from './db';
import { sealSecret } from './secrets';
import {
  RegistryError,
  translateConflict,
  type Operator,
  type RestrictedMode,
  type Site,
  type SiteHome,
  type SiteTarget,
} from './types';

const SITE_COLUMNS = `id, slug, name, domain, runtime, target, repo, push_subject, push_audience,
  home, restricted_mode, db_ref, files_ref, oidc_issuer, oidc_client_ref, provisioned_at, created_at`;

const nowIso = (): string => new Date().toISOString().slice(0, 19).replace('T', ' ');

const UNIQUE = /UNIQUE constraint failed/i;

/**
 * H1: claim the next site id in the registry before any file exists. The
 * `provision_attempts` primary key is the reservation; a concurrent claim on
 * the same id fails on the UNIQUE key and retries at the next free id. The
 * `sites` row itself stays last (§3.2, with `provisioned_at`).
 */
export async function claimProvisionAttempt(_operator: Operator, traceId: string): Promise<number> {
  const db = registryDb();
  for (let attempt = 0; attempt < 16; attempt += 1) {
    try {
      const result = await db
        .prepare(
          `INSERT INTO provision_attempts (id, trace_id, state)
           SELECT COALESCE(MAX(id), 0) + 1, ?, 'provisioning'
             FROM (SELECT id FROM sites UNION ALL SELECT id FROM provision_attempts)
           RETURNING id`,
        )
        .bind(traceId)
        .all<{ id: number }>();
      const row = result.results[0];
      if (row) return Number(row.id);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!UNIQUE.test(message)) throw error;
    }
  }
  throw new RegistryError(409, `could not claim a provisioning site id for ${traceId}`);
}

/** H1: record that this attempt created the site tree at `dir` (cleanup may remove it). */
export async function markAttemptDirectory(
  _operator: Operator,
  traceId: string,
  dir: string,
): Promise<void> {
  const result = await registryDb()
    .prepare(
      `UPDATE provision_attempts SET created_dir = 1, data_ref = ?, updated_at = datetime('now')
        WHERE trace_id = ? AND state = 'provisioning' RETURNING id`,
    )
    .bind(dir, traceId)
    .all<{ id: number }>();
  if (result.results.length === 0) throw new RegistryError(409, `provisioning attempt ${traceId} is not active`);
}

/** H1: retire a failed attempt (its id is never reused). */
export async function failProvisionAttempt(_operator: Operator, traceId: string): Promise<void> {
  await registryDb()
    .prepare(
      `UPDATE provision_attempts SET state = 'failed', updated_at = datetime('now')
        WHERE trace_id = ? AND state = 'provisioning'`,
    )
    .bind(traceId)
    .run();
}

/** H1: the `sites` row exists after a crash: the attempt is complete. */
export async function completeProvisionAttempt(_operator: Operator, traceId: string): Promise<void> {
  await registryDb()
    .prepare(
      `UPDATE provision_attempts SET state = 'complete', updated_at = datetime('now')
        WHERE trace_id = ? AND state = 'provisioning'`,
    )
    .bind(traceId)
    .run();
}

export interface StaleProvisionAttempt {
  site_id: number;
  trace_id: string;
  created_dir: number;
  data_ref: string | null;
}

/** H1: attempts left `provisioning` past the stale window, for the next attempt to reconcile. */
export async function listStaleProvisionAttempts(
  _operator: Operator,
  staleSeconds = 900,
): Promise<StaleProvisionAttempt[]> {
  const modifier = `-${Math.max(0, Math.floor(staleSeconds))} seconds`;
  const { results } = await registryDb()
    .prepare(
      `SELECT id AS site_id, trace_id, created_dir, data_ref FROM provision_attempts
        WHERE state = 'provisioning' AND updated_at <= datetime('now', ?)
        ORDER BY id`,
    )
    .bind(modifier)
    .all<StaleProvisionAttempt>();
  return results;
}

/** R3 test support: a read-only view of the registry's provisioning rows (K1: the store owns the SQL). */
export interface ProvisioningLedger {
  sites: Record<string, unknown>[];
  audits: Record<string, unknown>[];
  secrets: Record<string, unknown>[];
  attempts: Record<string, unknown>[];
}

export interface LedgerDb {
  prepare(sql: string): { all<T = Record<string, unknown>>(): Promise<{ results: T[] }> };
}

export async function readProvisioningLedger(db: LedgerDb): Promise<ProvisioningLedger> {
  const sites = await db
    .prepare(
      `SELECT id, slug, name, domain, runtime, target, db_ref, files_ref, oidc_issuer, oidc_client_ref,
              operator_token_sha256, provisioned_at
         FROM sites ORDER BY id`,
    )
    .all();
  const audits = await db
    .prepare(`SELECT action, status, detail_json, trace_id FROM registry_audit ORDER BY id`)
    .all();
  const secrets = await db.prepare(`SELECT kind, name, ciphertext FROM secrets ORDER BY id`).all();
  const attempts = await db
    .prepare(`SELECT id, trace_id, state, created_dir, data_ref FROM provision_attempts ORDER BY id`)
    .all();
  return { sites: sites.results, audits: audits.results, secrets: secrets.results, attempts: attempts.results };
}

export interface ProvisionStepReceipt {
  site_id: number | null;
  trace_id: string;
  step: string;
  status: 'ok' | 'failed';
  detail: Record<string, unknown>;
}

/** One step's receipt; detail carries ids, paths and an error category only (K16). */
export async function recordProvisionStep(
  operator: Operator,
  receipt: ProvisionStepReceipt,
): Promise<void> {
  const db = registryDb();
  await registryAudit(db, operator, {
    site_id: receipt.site_id,
    action: 'site_provision',
    status: receipt.status,
    trace_id: receipt.trace_id,
    detail_json: {
      step: receipt.step,
      ...(receipt.site_id === null ? {} : { site_id: receipt.site_id }),
      ...receipt.detail,
    },
  }).run();
}

export interface RegisterProvisionedSiteInput {
  id: number;
  trace_id: string;
  slug: string;
  name: string;
  domain?: string | null;
  target?: SiteTarget;
  repo?: string | null;
  push_subject?: string | null;
  push_audience?: string | null;
  home?: SiteHome;
  restricted_mode?: RestrictedMode;
  db_ref: string;
  files_ref: string;
  oidc_issuer: string;
  oidc_client_ref: string;
  oidc_client_secret: string;
  operator_token: string;
}

/**
 * The last step: `sites` + the sealed site token + the sealed OIDC client
 * secret + their `secret_rotate` rows + the register receipt in one batch.
 * The plaintext never reaches the database; only `sha256(operator_token)` is
 * stored on the row (K16, K15).
 */
export async function registerProvisionedSite(
  operator: Operator,
  input: RegisterProvisionedSiteInput,
): Promise<Site> {
  const db = registryDb();
  const hash = await sha256Hex(input.operator_token);
  const operatorCiphertext = await sealSecret(operator, input.operator_token);
  const oidcCiphertext = await sealSecret(operator, input.oidc_client_secret);
  const site = db
    .prepare(
      `INSERT INTO sites (id, slug, name, runtime, target, domain, repo, push_subject, push_audience,
         home, restricted_mode, db_ref, files_ref, oidc_issuer, oidc_client_ref,
         operator_token_sha256, provisioned_at)
       VALUES (?, ?, ?, 'bun', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       RETURNING ${SITE_COLUMNS}`,
    )
    .bind(
      input.id,
      input.slug,
      input.name,
      input.target ?? 'auto',
      input.domain ?? null,
      input.repo ?? null,
      input.push_subject ?? null,
      input.push_audience ?? null,
      input.home ?? 'docs',
      input.restricted_mode ?? 'hidden',
      input.db_ref,
      input.files_ref,
      input.oidc_issuer,
      input.oidc_client_ref,
      hash,
      nowIso(),
    );
  const operatorSecret = db
    .prepare(
      `INSERT INTO secrets (site_id, kind, name, ciphertext, key_version)
       SELECT id, 'site_operator', 'OPERATOR_TOKEN', ?, 1 FROM sites WHERE id = ?`,
    )
    .bind(operatorCiphertext, input.id);
  const operatorAudit = registryAudit(db, operator, {
    site_id: input.id,
    action: 'secret_rotate',
    status: 'ok',
    trace_id: input.trace_id,
    detail_json: { kind: 'site_operator', name: 'OPERATOR_TOKEN', action: 'put', site_id: input.id },
  });
  const oidcSecret = db
    .prepare(
      `INSERT INTO secrets (site_id, kind, name, ciphertext, key_version)
       SELECT id, 'oidc_client', 'OIDC_CLIENT_SECRET', ?, 1 FROM sites WHERE id = ?`,
    )
    .bind(oidcCiphertext, input.id);
  const oidcAudit = registryAudit(db, operator, {
    site_id: input.id,
    action: 'secret_rotate',
    status: 'ok',
    trace_id: input.trace_id,
    detail_json: { kind: 'oidc_client', name: 'OIDC_CLIENT_SECRET', action: 'put', site_id: input.id },
  });
  const registerAudit = registryAudit(db, operator, {
    site_id: input.id,
    action: 'site_provision',
    status: 'ok',
    trace_id: input.trace_id,
    detail_json: {
      step: 'register',
      site_id: input.id,
      slug: input.slug,
      db_ref: input.db_ref,
      files_ref: input.files_ref,
      provisioned_at: nowIso(),
    },
  });
  try {
    const results = await db.batch<Site>([
      site,
      operatorSecret,
      operatorAudit,
      oidcSecret,
      oidcAudit,
      registerAudit,
    ]);
    const row = results[0].results[0];
    if (!row) throw new RegistryError(500, 'site registration returned no row');
    return row;
  } catch (error) {
    return translateConflict(error, `site slug ${JSON.stringify(input.slug)} already exists`);
  }
}
