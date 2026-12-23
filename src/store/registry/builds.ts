/**
 * R1 — the registry's `builds` store (design v0.8 §4.1, §4.3; O7). The build
 * state of record: `running -> staged -> switching -> active`, or `failed` /
 * `stale`. Each move is one conditional UPDATE with `changes` checked; a
 * refused move is a 409.
 */
import { registryAudit } from './audit';
import { registryDb } from './db';
import {
  RegistryError,
  type Build,
  type BuildKind,
  type BuildMode,
  type BuildRunner,
  type BuildState,
  type BuildTrigger,
  type Operator,
} from './types';

const BUILD_COLUMNS = `id, site_id, project_id, kind, trigger, state, generation,
  source_commit, compiler_commit, compiler_sha256, runner_version, runner, mode,
  log_tail, error_category, receipt_json, created_at, started_at, finished_at`;

/** §4.1: `log_tail` is bounded to the last 8,192 characters. */
export const LOG_TAIL_LIMIT = 8192;

export interface QueueBuildInput {
  site_id: number;
  project_id?: number | null;
  kind: BuildKind;
  trigger: BuildTrigger;
  mode: BuildMode;
  runner?: BuildRunner;
  generation?: number | null;
  source_commit?: string | null;
  compiler_commit?: string | null;
  compiler_sha256?: string | null;
  runner_version?: string | null;
  receipt_json?: string | null;
}

export async function queueBuild(operator: Operator, input: QueueBuildInput): Promise<Build> {
  const db = registryDb();
  // §4.1: generation is static builds only; a server build has no fence.
  const generation = input.mode === 'static' ? (input.generation ?? null) : null;
  const insert = db
    .prepare(
      `INSERT INTO builds (site_id, project_id, kind, trigger, state, generation, source_commit,
         compiler_commit, compiler_sha256, runner_version, runner, mode, receipt_json)
       VALUES (?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?, ?, ?, ?)
       RETURNING ${BUILD_COLUMNS}`,
    )
    .bind(
      input.site_id,
      input.project_id ?? null,
      input.kind,
      input.trigger,
      generation,
      input.source_commit ?? null,
      input.compiler_commit ?? null,
      input.compiler_sha256 ?? null,
      input.runner_version ?? null,
      input.runner ?? 'local',
      input.mode,
      input.receipt_json ?? null,
    );
  const audit = registryAudit(db, operator, {
    site_id: input.site_id,
    action: 'build_queued',
    status: 'ok',
    detail_json: {
      kind: input.kind,
      trigger: input.trigger,
      mode: input.mode,
      project_id: input.project_id ?? null,
    },
  });
  const results = await db.batch<Build>([insert, audit]);
  return results[0].results[0];
}

export async function getBuild(operator: Operator, id: number): Promise<Build | null> {
  return registryDb()
    .prepare(`SELECT ${BUILD_COLUMNS} FROM builds WHERE id = ?`)
    .bind(id)
    .first<Build>();
}

export async function listBuilds(operator: Operator, siteId: number, state?: BuildState): Promise<Build[]> {
  const db = registryDb();
  if (state === undefined) {
    const { results } = await db
      .prepare(`SELECT ${BUILD_COLUMNS} FROM builds WHERE site_id = ? ORDER BY id`)
      .bind(siteId)
      .all<Build>();
    return results;
  }
  const { results } = await db
    .prepare(`SELECT ${BUILD_COLUMNS} FROM builds WHERE site_id = ? AND state = ? ORDER BY id`)
    .bind(siteId, state)
    .all<Build>();
  return results;
}

async function move(
  id: number,
  from: BuildState,
  to: BuildState,
  extraSet = '',
  extraValues: readonly unknown[] = [],
): Promise<void> {
  const result = await registryDb()
    .prepare(`UPDATE builds SET state = ?${extraSet} WHERE id = ? AND state = ?`)
    .bind(to, ...extraValues, id, from)
    .run();
  if (result.meta.changes !== 1) {
    throw new RegistryError(409, `build ${id} cannot move from ${from} to ${to}`);
  }
}

export async function markBuildRunning(operator: Operator, id: number): Promise<void> {
  const db = registryDb();
  // K12: the audit row is the same batch and the same guard as the move, so a
  // refused move writes no `build_run` row and a refused audit rolls it back.
  const audit = db
    .prepare(
      `INSERT INTO registry_audit (actor_sub, site_id, action, status, detail_json)
       SELECT ?, b.site_id, 'build_run', 'ok', json_object('build_id', b.id, 'trigger', b.trigger)
       FROM builds b WHERE b.id = ? AND b.state = 'queued'`,
    )
    .bind(operator.sub, id);
  const update = db
    .prepare(
      `UPDATE builds SET state = 'running', started_at = datetime('now') WHERE id = ? AND state = 'queued'`,
    )
    .bind(id);
  const results = await db.batch([audit, update]);
  if (results[1].meta.changes !== 1) {
    throw new RegistryError(409, `build ${id} cannot move from queued to running`);
  }
}

export async function markBuildStaged(operator: Operator, id: number): Promise<void> {
  await move(id, 'running', 'staged');
}

/**
 * §4.1: only a staged build moves to switching.
 * F12 (deferred to ST1): the move to `switching` and its `deploys` row are two
 * operations until ST1 pairs them atomically and adds transition timestamps
 * (design:400-409) in its own registry migration.
 */
export async function markBuildSwitching(operator: Operator, id: number): Promise<void> {
  await move(id, 'staged', 'switching');
}

/** §4.1: only a switching build moves to active. */
export async function markBuildActive(operator: Operator, id: number): Promise<void> {
  await move(id, 'switching', 'active', ', finished_at = datetime(\'now\')');
}

/**
 * ASSUMPTION: §4.1 does not name the states a failed build may move from; a
 * build can fail before staging, so any non-terminal state is admitted.
 */
export async function markBuildFailed(
  operator: Operator,
  id: number,
  errorCategory: string | null = null,
): Promise<void> {
  const result = await registryDb()
    .prepare(
      `UPDATE builds SET state = 'failed', error_category = COALESCE(?, error_category),
         finished_at = datetime('now')
       WHERE id = ? AND state IN ('queued', 'running', 'staged', 'switching')`,
    )
    .bind(errorCategory, id)
    .run();
  if (result.meta.changes !== 1) {
    throw new RegistryError(409, `build ${id} cannot move to failed`);
  }
}

/** §2.2: a staged build whose generation is no longer current becomes stale. */
export async function markBuildStale(operator: Operator, id: number): Promise<void> {
  await move(id, 'staged', 'stale', ', finished_at = datetime(\'now\')');
}

/**
 * C1 (§8.2): the claim marker written into `receipt_json` before the relay
 * forwards a batch. A later retry sees `running` + this marker and answers
 * 409 rather than importing twice; the operator recovers by ending the build
 * with `markBuildRefused(operator, id, reason)` (or `markBuildFailed`).
 */
export const INGEST_CLAIM_MARKER = '{"ingest":"claimed"}';

/**
 * C1 (§8.2): claim a running, unclaimed build before forwarding the batch.
 * One conditional UPDATE; true only for the request whose UPDATE changed the
 * row, so a concurrent request or a retry after a crash loses the claim.
 */
export async function claimBuildForIngest(operator: Operator, id: number, marker: string): Promise<boolean> {
  const result = await registryDb()
    .prepare(
      `UPDATE builds SET receipt_json = ? WHERE id = ? AND state = 'running' AND receipt_json IS NULL`,
    )
    .bind(marker, id)
    .run();
  return result.meta.changes === 1;
}

/**
 * C1 (§8.2): the compile ingest relay's success — a running ingest build
 * finalises `active` with the counts and audit ids in its receipt. There is no
 * `ingested` state in the schema's CHECK; `active` is the terminal success.
 */
export async function markBuildIngested(operator: Operator, id: number, receipt: string): Promise<void> {
  const result = await registryDb()
    .prepare(
      `UPDATE builds SET state = 'active', receipt_json = ?, finished_at = datetime('now')
       WHERE id = ? AND state = 'running'`,
    )
    .bind(receipt, id)
    .run();
  if (result.meta.changes !== 1) {
    throw new RegistryError(409, `build ${id} cannot move from running to active`);
  }
}

/**
 * C1 (§8.2, K18): a refused ingest — the build ends `refused` with the reason
 * in `error_category`; the bounded column keeps a site's error text small.
 */
export async function markBuildRefused(operator: Operator, id: number, reason: string): Promise<void> {
  const bounded = reason.length <= 500 ? reason : reason.slice(0, 500);
  const result = await registryDb()
    .prepare(
      `UPDATE builds SET state = 'refused', error_category = ?, finished_at = datetime('now')
       WHERE id = ? AND state IN ('queued', 'running')`,
    )
    .bind(bounded, id)
    .run();
  if (result.meta.changes !== 1) {
    throw new RegistryError(409, `build ${id} cannot move to refused`);
  }
}

/**
 * C1 fix round 2 (M2, K18): a preflight refusal ends a build only while no
 * request has claimed it (`receipt_json IS NULL`); a claim that raced the
 * preflight wins and this throws 409. The claimant alone ends its build.
 */
export async function refuseUnclaimedBuild(operator: Operator, id: number, reason: string): Promise<void> {
  const bounded = reason.length <= 500 ? reason : reason.slice(0, 500);
  const result = await registryDb()
    .prepare(
      `UPDATE builds SET state = 'refused', error_category = ?, finished_at = datetime('now')
       WHERE id = ? AND state IN ('queued', 'running') AND receipt_json IS NULL`,
    )
    .bind(bounded, id)
    .run();
  if (result.meta.changes !== 1) {
    throw new RegistryError(409, `build ${id} was claimed or cannot move to refused`);
  }
}

export async function setBuildLogTail(
  operator: Operator,
  id: number,
  logTail: string | null,
  errorCategory?: string | null,
): Promise<void> {
  const bounded = logTail === null || logTail.length <= LOG_TAIL_LIMIT ? logTail : logTail.slice(-LOG_TAIL_LIMIT);
  const result = await registryDb()
    .prepare(
      `UPDATE builds SET log_tail = ?, error_category = COALESCE(?, error_category) WHERE id = ?`,
    )
    .bind(bounded, errorCategory ?? null, id)
    .run();
  if (result.meta.changes !== 1) throw new RegistryError(404, `build ${id} not found`);
}
