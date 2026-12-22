/**
 * R1 — the registry's `site_lease` and `deploys` store (design v0.8 §4.1,
 * §4.3; K20's registry half). The lease is one compare-and-set statement per
 * site (§4.1, O17: a row keyed by `site_id`), with a fencing epoch: every
 * take increments it, and every renewal and deploy transition is one
 * conditional `UPDATE ... WHERE epoch = ?` with `changes` checked against the
 * current, unexpired lease of the same site.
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

export interface LeaseRow {
  epoch: number;
  expires_at: number;
}

/**
 * §4.1: `INSERT ... ON CONFLICT(site_id) DO UPDATE ... WHERE site_lease.expires_at < now`
 * with `RETURNING epoch, expires_at`, so the receipt is bound to the write
 * this call made (F2: a separate SELECT could return a successor's epoch).
 * One row per site (O17): a live lease on another site does not delay this
 * one. The clock is the database's own (`strftime('%s', 'now')`), read when
 * the statement runs — never a `Date.now()` sampled before the round trip,
 * which could let a lease that expires in between pass its own expiry check.
 * An empty RETURNING answers 409; an expired lease or an empty table is taken
 * and `epoch` increments.
 */
const DB_NOW = `CAST(strftime('%s', 'now') AS INTEGER)`;

export async function takeLease(
  operator: Operator,
  siteId: number,
  holder: string,
  ttlSeconds: number,
): Promise<LeaseRow> {
  const db = registryDb();
  const results = await db.batch<LeaseRow>([
    db
      .prepare(
        `INSERT INTO site_lease (site_id, holder, epoch, expires_at)
         VALUES (?, ?, 1, ${DB_NOW} + ?)
         ON CONFLICT(site_id) DO UPDATE SET
           holder = excluded.holder,
           epoch = site_lease.epoch + 1,
           expires_at = excluded.expires_at
         WHERE site_lease.expires_at < ${DB_NOW}
         RETURNING epoch, expires_at`,
      )
      .bind(siteId, holder, ttlSeconds),
  ]);
  const row = results[0].results[0];
  if (!row) throw new RegistryError(409, 'site lease is held');
  return { epoch: Number(row.epoch), expires_at: Number(row.expires_at) };
}

/**
 * Conditional on this site's `holder AND epoch` and a live lease (F2: a
 * released or expired lease is nobody's to renew); a stale holder changes
 * nothing -> 409. The expiry is the database clock's, at the statement.
 */
export async function renewLease(
  operator: Operator,
  siteId: number,
  holder: string,
  epoch: number,
  ttlSeconds: number,
): Promise<LeaseRow> {
  const results = await registryDb().batch<LeaseRow>([
    registryDb()
      .prepare(
        `UPDATE site_lease SET expires_at = ${DB_NOW} + ?
         WHERE site_id = ? AND holder = ? AND epoch = ? AND expires_at >= ${DB_NOW}
         RETURNING epoch, expires_at`,
      )
      .bind(ttlSeconds, siteId, holder, epoch),
  ]);
  const row = results[0].results[0];
  if (!row) {
    throw new RegistryError(409, 'lease renewal refused: stale holder, epoch or expiry');
  }
  return { epoch: Number(row.epoch), expires_at: Number(row.expires_at) };
}

/**
 * Releases this site's lease by expiring it (expires_at = 0): the row and its
 * epoch stay, so the next take increments the epoch rather than restarting
 * at 1.
 */
export async function releaseLease(
  operator: Operator,
  siteId: number,
  holder: string,
  epoch: number,
): Promise<void> {
  const result = await registryDb()
    .prepare(
      `UPDATE site_lease SET expires_at = 0 WHERE site_id = ? AND holder = ? AND epoch = ?`,
    )
    .bind(siteId, holder, epoch)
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
  holder: string;
  lease_epoch: number;
  receipt_json?: string | null;
}

/**
 * §4.3: the row is its own audit — one statement, no registry_audit row.
 * F3: the insert names the current, unexpired lease of the deploy's own site
 * (O17) in the same statement, so a stale or released holder writes nothing
 * and answers 409.
 * F9: a withdrawal row is written `pending` by the withdrawal worker (ST1; its host steps are ST3);
 * this deployment-only helper refuses one.
 * F12 (deferred to ST1): the build's move to `switching` and this row are two
 * operations until ST1 pairs them atomically and adds transition timestamps
 * (design:400-409) in its own registry migration.
 * ST1's reconcile runs under the current holder/epoch while retaining the
 * original attempt's epoch; that successor path is ST1's, not this helper's.
 */
export async function recordDeploySwitching(
  operator: Operator,
  input: RecordDeploySwitchingInput,
): Promise<Deploy> {
  if (input.kind === 'withdrawal') {
    throw new RegistryError(409, 'a withdrawal row is written pending by the withdrawal worker (ST1)');
  }
  const db = registryDb();
  const insert = db
    .prepare(
      `INSERT INTO deploys (site_id, build_id, kind, state, target, artifact_sha256, version_id,
         actor_sub, lease_epoch, receipt_json)
       SELECT ?, ?, 'deploy', 'switching', ?, ?, ?, ?, ?, ?
       WHERE (SELECT epoch FROM site_lease WHERE site_id = ?) = ?
         AND (SELECT holder FROM site_lease WHERE site_id = ?) = ?
         AND (SELECT expires_at FROM site_lease WHERE site_id = ?) >= ${DB_NOW}
       RETURNING ${DEPLOY_COLUMNS}`,
    )
    .bind(
      input.site_id,
      input.build_id ?? null,
      input.target ?? null,
      input.artifact_sha256 ?? null,
      input.version_id ?? null,
      operator.sub,
      input.lease_epoch,
      input.receipt_json ?? null,
      input.site_id,
      input.lease_epoch,
      input.site_id,
      input.holder,
      input.site_id,
    );
  const results = await db.batch<Deploy>([insert]);
  const deploy = results[0].results[0];
  if (!deploy) {
    throw new RegistryError(
      409,
      `site lease is not held by ${input.holder} at epoch ${input.lease_epoch}`,
    );
  }
  return deploy;
}

/**
 * Conditional on `id AND lease_epoch AND state = 'switching'` and F3's
 * current, unexpired lease of the deploy row's own site (O17: the fence names
 * `deploys.site_id`, never a caller-supplied site) in the same statement; a
 * stale or released holder changes nothing -> 409.
 * ST1's successor reconcile runs under the current holder/epoch while
 * retaining the original attempt's epoch; that path is ST1's, not this one.
 */
export async function finishDeploy(
  operator: Operator,
  id: number,
  epoch: number,
  state: 'active' | 'failed',
  holder: string,
  receipt?: string | null,
): Promise<void> {
  const result = await registryDb()
    .prepare(
      `UPDATE deploys SET
         state = ?,
         receipt_json = COALESCE(?, receipt_json),
         activated_at = CASE WHEN ? = 'active' AND activated_at IS NULL THEN datetime('now') ELSE activated_at END
       WHERE id = ? AND lease_epoch = ? AND state = 'switching'
         AND (SELECT epoch FROM site_lease WHERE site_id = deploys.site_id) = ?
         AND (SELECT holder FROM site_lease WHERE site_id = deploys.site_id) = ?
         AND (SELECT expires_at FROM site_lease WHERE site_id = deploys.site_id) >= ${DB_NOW}`,
    )
    .bind(state, receipt ?? null, state, id, epoch, epoch, holder)
    .run();
  if (result.meta.changes !== 1) {
    throw new RegistryError(409, `deploy ${id} cannot finish at epoch ${epoch} by ${holder}`);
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
