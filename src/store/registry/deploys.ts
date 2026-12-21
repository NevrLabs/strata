/**
 * R1 — the registry's `site_lease` and `deploys` store (design v0.8 §4.1,
 * §4.3; K20's registry half). The lease is the one compare-and-set statement
 * of §4.1, with a fencing epoch: every take increments it, and every renewal
 * and deploy transition is one conditional `UPDATE ... WHERE epoch = ?` with
 * `changes` checked.
 */
import { registryDb } from './db';
import {
  RegistryError,
  type Deploy,
  type DeployKind,
  type Operator,
} from './types';

const DEPLOY_COLUMNS = `id, site_id, build_id, kind, state, target, artifact_sha256, version_id,
  actor_sub, lease_epoch, receipt_json, activated_at, rolled_back_at`;

const nowSeconds = (): number => Math.floor(Date.now() / 1000);

export interface LeaseRow {
  epoch: number;
  expires_at: number;
}

/**
 * §4.1: `INSERT ... ON CONFLICT(id) DO UPDATE ... WHERE site_lease.expires_at < ?`.
 * A live lease changes nothing (`changes` 0) and answers 409; an expired one
 * or an empty table is taken and `epoch` increments.
 */
export async function takeLease(
  operator: Operator,
  holder: string,
  ttlSeconds: number,
): Promise<LeaseRow> {
  const db = registryDb();
  const now = nowSeconds();
  const expiresAt = now + ttlSeconds;
  const result = await db
    .prepare(
      `INSERT INTO site_lease (id, holder, epoch, expires_at)
       VALUES (1, ?, 1, ?)
       ON CONFLICT(id) DO UPDATE SET
         holder = excluded.holder,
         epoch = site_lease.epoch + 1,
         expires_at = excluded.expires_at
       WHERE site_lease.expires_at < ?`,
    )
    .bind(holder, expiresAt, now)
    .run();
  if (result.meta.changes !== 1) throw new RegistryError(409, 'site lease is held');
  const row = await db
    .prepare(`SELECT epoch, expires_at FROM site_lease WHERE id = 1`)
    .first<LeaseRow>();
  if (!row) throw new RegistryError(500, 'site lease row missing after take');
  return { epoch: Number(row.epoch), expires_at: Number(row.expires_at) };
}

/** Conditional on `holder AND epoch`; a stale holder changes nothing -> 409. */
export async function renewLease(
  operator: Operator,
  holder: string,
  epoch: number,
  ttlSeconds: number,
): Promise<LeaseRow> {
  const expiresAt = nowSeconds() + ttlSeconds;
  const result = await registryDb()
    .prepare(`UPDATE site_lease SET expires_at = ? WHERE id = 1 AND holder = ? AND epoch = ?`)
    .bind(expiresAt, holder, epoch)
    .run();
  if (result.meta.changes !== 1) {
    throw new RegistryError(409, 'lease renewal refused: stale holder or epoch');
  }
  return { epoch, expires_at: expiresAt };
}

/**
 * Releases the lease by expiring it (expires_at = 0): the row and its epoch
 * stay, so the next take increments the epoch rather than restarting at 1.
 */
export async function releaseLease(operator: Operator, holder: string, epoch: number): Promise<void> {
  const result = await registryDb()
    .prepare(`UPDATE site_lease SET expires_at = 0 WHERE id = 1 AND holder = ? AND epoch = ?`)
    .bind(holder, epoch)
    .run();
  if (result.meta.changes !== 1) {
    throw new RegistryError(409, 'lease release refused: stale holder or epoch');
  }
}

export interface RecordDeploySwitchingInput {
  site_id: number;
  build_id?: number | null;
  kind?: DeployKind;
  target?: string | null;
  artifact_sha256?: string | null;
  version_id?: string | null;
  lease_epoch: number;
  receipt_json?: string | null;
}

/** §4.3: the row is its own audit — one statement, no registry_audit row. */
export async function recordDeploySwitching(
  operator: Operator,
  input: RecordDeploySwitchingInput,
): Promise<Deploy> {
  const db = registryDb();
  const insert = db
    .prepare(
      `INSERT INTO deploys (site_id, build_id, kind, state, target, artifact_sha256, version_id,
         actor_sub, lease_epoch, receipt_json)
       VALUES (?, ?, ?, 'switching', ?, ?, ?, ?, ?, ?)
       RETURNING ${DEPLOY_COLUMNS}`,
    )
    .bind(
      input.site_id,
      input.build_id ?? null,
      input.kind ?? 'deploy',
      input.target ?? null,
      input.artifact_sha256 ?? null,
      input.version_id ?? null,
      operator.sub,
      input.lease_epoch,
      input.receipt_json ?? null,
    );
  const results = await db.batch<Deploy>([insert]);
  return results[0].results[0];
}

/** Conditional on `id AND lease_epoch`; a stale epoch changes nothing -> 409. */
export async function finishDeploy(
  operator: Operator,
  id: number,
  epoch: number,
  state: 'active' | 'failed',
  receipt?: string | null,
): Promise<void> {
  const result = await registryDb()
    .prepare(
      `UPDATE deploys SET
         state = ?,
         receipt_json = COALESCE(?, receipt_json),
         activated_at = CASE WHEN ? = 'active' AND activated_at IS NULL THEN datetime('now') ELSE activated_at END
       WHERE id = ? AND lease_epoch = ? AND state = 'switching'`,
    )
    .bind(state, receipt ?? null, state, id, epoch)
    .run();
  if (result.meta.changes !== 1) {
    throw new RegistryError(409, `deploy ${id} cannot finish at epoch ${epoch}`);
  }
}

export async function listDeployWithdrawals(operator: Operator, siteId: number): Promise<Deploy[]> {
  const { results } = await registryDb()
    .prepare(
      `SELECT ${DEPLOY_COLUMNS} FROM deploys WHERE site_id = ? AND kind = 'withdrawal' ORDER BY id`,
    )
    .bind(siteId)
    .all<Deploy>();
  return results;
}
