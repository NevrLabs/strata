/**
 * N3 — what a site asks of the registry for itself (design v0.8 §3.3 605, §6.1 813-821, §6.4
 * 892-899; K12, K15; O7): the release of a project's pull credential, and the event a trigger
 * sends — the `builds` row with its `project_trigger` and `build_queued` rows, one queued build
 * per project and kind. Each write's audit row is in the same batch as the write it records,
 * gated on the same predicate, so a refused write records nothing and a refused audit rolls
 * the write back (K12).
 */
import { BUILD_COLUMNS, getBuild, type QueueBuildInput } from './builds';
import { registryDb } from './db';
import { withSecret } from './secrets';
import { RegistryError, type Build, type Operator } from './types';

/** §3.3's three values, as a `github_pull` secret holds them: one JSON object per source. */
export interface PullCredential {
  app_id: string;
  private_key: string;
  installation_id: string;
}

/** Anything but the three non-empty strings is a registry fault (500), never a release. */
export function parsePullCredential(plaintext: string): PullCredential {
  let value: unknown;
  try {
    value = JSON.parse(plaintext);
  } catch {
    throw new RegistryError(500, 'the github_pull secret is not a credential');
  }
  const { app_id, private_key, installation_id } = (value ?? {}) as Record<string, unknown>;
  if (
    typeof app_id !== 'string' || typeof private_key !== 'string' || typeof installation_id !== 'string' ||
    app_id === '' || private_key === '' || installation_id === ''
  ) {
    throw new RegistryError(500, 'the github_pull secret is not a credential');
  }
  return { app_id, private_key, installation_id };
}

/**
 * §3.3: the pull credential of the site's own project `projectId`, unsealed for the caller
 * that uses it (the site's tick) and audited `credential_release` in the same transaction.
 * The audit row is gated on the secret still being an active `github_pull` one when it lands;
 * a lost race — a revoke between the read and the batch — answers the one 404 and releases
 * nothing. K15: another site's project, an unknown project and a source without a credential
 * are the same 404. A failed audit insert throws before the plaintext leaves (K12).
 */
export async function releasePullCredential(
  operator: Operator,
  siteId: number,
  projectId: number,
): Promise<PullCredential> {
  const db = registryDb();
  const source = await db
    .prepare(
      `SELECT s.credential_id FROM sources s JOIN projects p ON p.id = s.project_id
       WHERE s.project_id = ? AND p.site_id = ?`,
    )
    .bind(projectId, siteId)
    .first<{ credential_id: number | null }>();
  if (!source || source.credential_id === null) throw new RegistryError(404, 'not found');
  const credentialId = source.credential_id;
  return withSecret(operator, credentialId, async (plaintext): Promise<PullCredential> => {
    const credential = parsePullCredential(plaintext);
    const audit = db
      .prepare(
        `INSERT INTO registry_audit (actor_sub, site_id, action, status, detail_json)
         SELECT ?, ?, 'credential_release', 'ok', ?
         WHERE EXISTS (SELECT 1 FROM secrets WHERE id = ? AND kind = 'github_pull' AND revoked_at IS NULL)`,
      )
      .bind(
        operator.sub,
        siteId,
        JSON.stringify({ project_id: projectId, credential_id: credentialId }),
        credentialId,
      );
    const results = await db.batch([audit]);
    if (results[0].meta.changes !== 1) throw new RegistryError(404, 'not found');
    return credential;
  });
}

export interface QueuedOnce {
  build: Build;
  /** False: a build of this project and kind was already queued — that row, nothing written. */
  created: boolean;
}

/**
 * §6.1: one queued build per project and kind (the site itself is the `NULL` project). The
 * three statements of one batch read one predicate — no `queued` build of this site, project
 * and kind — so the two audit rows (`project_trigger`, `build_queued`, §4.3) and the row land
 * together or not at all; a second event while one is queued returns the existing row.
 */
export async function queueBuildOnce(operator: Operator, input: QueueBuildInput): Promise<QueuedOnce> {
  // §3.1: the site's events route is for server ingest only — anything else is the one 404 (K15).
  if (input.kind !== 'ingest' || input.mode !== 'server') throw new RegistryError(404, 'not found');
  const db = registryDb();
  const projectId = input.project_id ?? null;
  // §4.1: generation is static builds only; a server build has no fence.
  const generation = input.mode === 'static' ? (input.generation ?? null) : null;
  const noneQueued = `NOT EXISTS (
    SELECT 1 FROM builds WHERE site_id = ? AND project_id IS ? AND kind = ? AND state = 'queued'
  )`;
  const gate = [input.site_id, projectId, input.kind];
  const projectTrigger = db
    .prepare(
      `INSERT INTO registry_audit (actor_sub, site_id, action, status, detail_json)
       SELECT ?, ?, 'project_trigger', 'ok', ?
       WHERE ${noneQueued}`,
    )
    .bind(operator.sub, input.site_id, JSON.stringify({ project_id: projectId, trigger: input.trigger }), ...gate);
  const queued = db
    .prepare(
      `INSERT INTO registry_audit (actor_sub, site_id, action, status, detail_json)
       SELECT ?, ?, 'build_queued', 'ok', ?
       WHERE ${noneQueued}`,
    )
    .bind(
      operator.sub,
      input.site_id,
      JSON.stringify({ kind: input.kind, trigger: input.trigger, mode: input.mode, project_id: projectId }),
      ...gate,
    );
  const insert = db
    .prepare(
      `INSERT INTO builds (site_id, project_id, kind, trigger, state, generation, source_commit,
         compiler_commit, compiler_sha256, runner_version, runner, mode, receipt_json)
       SELECT ?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?, ?, ?, ?
       WHERE ${noneQueued}
       RETURNING ${BUILD_COLUMNS}`,
    )
    .bind(
      input.site_id,
      projectId,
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
      ...gate,
    );
  const results = await db.batch<Build>([projectTrigger, queued, insert]);
  const build = results[2].results[0];
  if (build) return { build, created: true };
  // The gate held: the queued build this event duplicates, as it stands now.
  const existing = await db
    .prepare(
      `SELECT ${BUILD_COLUMNS} FROM builds
       WHERE site_id = ? AND project_id IS ? AND kind = ? AND state = 'queued' ORDER BY id LIMIT 1`,
    )
    .bind(...gate)
    .first<Build>();
  if (!existing) throw new RegistryError(409, `a queued build of kind ${input.kind} was taken just now; send the event again`);
  return { build: existing, created: false };
}

/** §6.4 (N3 fix 1): how the site's own ingest of one of its queued builds ended. */
export interface FinishBuildInput {
  build_id: number;
  state: 'active' | 'failed';
  error_category: string | null;
}

/**
 * §6.4: the completion event — one queued build of this site moves to its terminal state
 * (`active`, or `failed`), its `build_run` row (§4.3's row for a build that ran; the detail says
 * how it ended) in the same batch and under the same guard, so a refused move records nothing
 * and a refused audit rolls the move back (K12). K15: an unknown build and another site's are
 * the one 404, as are a build that is not this site's server ingest; this site's ingest build
 * that already ended is the 409 — a build ends once. Until the
 * site reports, the row stays `queued` and the trigger answers 409 (in flight), so a trigger
 * works every time it is asked (B2).
 */
export async function finishBuild(operator: Operator, siteId: number, input: FinishBuildInput): Promise<Build> {
  const build = await getBuild(operator, input.build_id);
  // §3.1: only this site's server ingest builds are the site's to end (K15's one 404).
  if (!build || build.site_id !== siteId || build.kind !== 'ingest' || build.mode !== 'server') {
    throw new RegistryError(404, 'not found');
  }
  const db = registryDb();
  const audit = db
    .prepare(
      `INSERT INTO registry_audit (actor_sub, site_id, action, status, detail_json)
       SELECT ?, site_id, 'build_run', ?, json_object('build_id', id, 'state', ?, 'error_category', ?)
       FROM builds WHERE id = ? AND site_id = ? AND state = 'queued' AND kind = 'ingest' AND mode = 'server'`,
    )
    .bind(operator.sub, input.state === 'active' ? 'ok' : 'failed', input.state, input.error_category, input.build_id, siteId);
  const update = db
    .prepare(
      `UPDATE builds SET state = ?, error_category = COALESCE(?, error_category),
         started_at = COALESCE(started_at, datetime('now')), finished_at = datetime('now')
       WHERE id = ? AND site_id = ? AND state = 'queued' AND kind = 'ingest' AND mode = 'server'
       RETURNING ${BUILD_COLUMNS}`,
    )
    .bind(input.state, input.error_category, input.build_id, siteId);
  const results = await db.batch<Build>([audit, update]);
  // RETURNING names the row the move wrote (F8); nothing means the build ended in between.
  const ended = results[1].results[0];
  if (!ended) throw new RegistryError(409, `build ${input.build_id} already ended`);
  return ended;
}
