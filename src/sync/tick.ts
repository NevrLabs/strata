/**
 * N3 — the tick and the manual trigger: the two things that start a server site's pull
 * (design v0.8 §6.1, §6.3, §6.4; L2, L6; K12, K15).
 *
 * The tick is one unit per site. It takes the site's lease in the registry first — §4.1's
 * `site_lease`, keyed by site (F11) — so the Workers cron and the Bun timer, or two isolates,
 * never tick one site: a held lease means "busy", and the tick returns without touching a
 * source. Under the lease it runs the audit retention when `AUDIT_RETENTION_DAYS` is set (L6,
 * whatever the site's sources), then every pull source row: the source's project names a
 * registry project (`projects.registry_id`), the registry releases that project's credential
 * to this site and audits `credential_release` (§3.3), `syncConfig` is built from it and held
 * in memory for the tick only, and the reconcile runs as it always has — one fetch budget
 * shared across the sources, one source failing never blocks the rest. The lease is released
 * in `finally`, so a failed tick frees it too.
 *
 * The manual trigger (§6.4) is the same pull for one project, behind the registry's `builds`
 * row: the event first (one queued build per project and kind — a second request gets the
 * existing row and re-ingests nothing), the site's `project_trigger` and `build_queued` rows
 * next (K12: a failed audit insert refuses the ingest), the pull last. An upload or WYSIWYG
 * project has no pull source and re-ingests nothing. The legacy env-trio pull of `./worker/pull`
 * (`src/worker.ts`) is not this tick: it stays as it is until the cutover (§10).
 */
import { auditRetentionDays, purgeAudit, recordTrigger } from '../store/audit';
import {
  ControlPlaneError,
  controlPlane,
  queueBuildEvent,
  releasePullCredential,
  releaseTickLease,
  takeTickLease,
  tickHolder,
  type BuildEvent,
  type ControlPlane,
  type QueuedBuild,
} from '../store/control-plane';
import { listProjects, type Project } from '../store/projects';
import { listSyncSources, markSourceRun, type SyncSource } from '../store/sync';
import type { Reader } from '../store/types';
import { fetchBudget, type FetchBudget } from './github';
import { reconcileSource } from './reconcile';

/** §6.3: one timer per site, every ten minutes — the Workers cron's period. */
export const TICK_INTERVAL_MS = 10 * 60 * 1000;

/**
 * The tick's lease TTL (a lane value). A tick is seconds — a token, a tree and at most 45
 * fetches per source — so five minutes outlives any live tick, and a dead tick's lease ends
 * well before the next tick, which would otherwise skip its turn.
 */
export const TICK_LEASE_SECONDS = 300;

export interface TickOptions {
  /** The control plane; the default is the site's (`STRATA_REGISTRY_URL` and the site token). */
  registry?: ControlPlane | null;
  /** The retention setting; the default is the site's `AUDIT_RETENTION_DAYS` (null: kept). */
  retentionDays?: number | null;
  fetchImpl?: typeof fetch;
  /** Names the lease's holder: `cloudflare` or `bun`. */
  runtime?: string;
}

export interface TickReport {
  retention: { days: number; deleted: number } | null;
  lease: 'taken' | 'held' | 'no-registry';
  /** The pull source rows the tick saw. */
  sources: number;
  /** The sources that ran a reconcile. */
  pulled: number;
  errors: string[];
}

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** A registry project id as the projection carries it (`registry_id` is untyped there). */
const registryIdOf = (project: Project): number | null => {
  const id = Number(project.registry_id);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
};

/** §6.3: one tick — the lease, the retention, every pull source, the release. */
export async function tick(options: TickOptions = {}): Promise<TickReport> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const registry = options.registry === undefined ? controlPlane() : options.registry;
  const days = options.retentionDays === undefined ? auditRetentionDays() : options.retentionDays;
  const report: TickReport = { retention: null, lease: 'no-registry', sources: 0, pulled: 0, errors: [] };
  if (!registry) return report;

  // PROBE 2 (not for merge): a held lease is not honoured — the tick runs on regardless.
  const lease =
    (await takeTickLease(registry, tickHolder(options.runtime ?? 'site'), TICK_LEASE_SECONDS, fetchImpl)) ??
    ({ holder: 'probe', epoch: 0, expiresAt: 0 } satisfies TickLease);
  if (lease === null) {
    report.lease = 'held';
    return report;
  }
  report.lease = 'taken';
  try {
    // L6: the step runs only when the install set a window; unset keeps every row.
    if (days !== null) report.retention = { days, deleted: (await purgeAudit(days)).deleted };
    await pullSources(registry, report, fetchImpl);
  } finally {
    await releaseTickLease(registry, lease, fetchImpl).catch((error: unknown) => {
      console.error('tick: the site lease was not released; it ends with its TTL', error);
    });
  }
  return report;
}

/** Every pull source row under one fetch budget (§6: one cap per tick), least recently run first. */
async function pullSources(registry: ControlPlane, report: TickReport, fetchImpl: typeof fetch): Promise<void> {
  const sources = await listSyncSources();
  report.sources = sources.length;
  if (sources.length === 0) return;
  const registryIds = new Map((await listProjects()).map((project) => [project.id, registryIdOf(project)]));
  const fetches = fetchBudget();
  for (const source of sources) {
    if (fetches.remaining <= 0) break;
    const registryId = registryIds.get(source.project_id) ?? null;
    try {
      if (registryId === null) throw new Error('the project has no registry id; its credential cannot be released');
      await pullSource(source, registryId, registry, fetchImpl, fetches);
      report.pulled += 1;
    } catch (error) {
      report.errors.push(`${source.repo}: ${message(error)}`);
      console.error(`sync ${source.repo}:`, error);
    }
    await markSourceRun(source.id, source.project_id);
  }
}

/** §6.3: one source — the registry releases its project's credential (audited there), then the reconcile. */
export async function pullSource(
  source: SyncSource,
  registryProjectId: number,
  registry: ControlPlane,
  fetchImpl: typeof fetch = fetch,
  fetches: FetchBudget = fetchBudget(),
): Promise<void> {
  const cfg = await releasePullCredential(registry, registryProjectId, fetchImpl);
  await reconcileSource(source, cfg, fetchImpl, fetches);
}

/** A refusal the trigger route answers with its status; anything else propagates. */
export class TriggerError extends Error {
  constructor(
    readonly status: 404 | 409 | 503,
    message: string,
  ) {
    super(message);
    this.name = 'TriggerError';
  }
}

export interface TriggerResult {
  project: Project;
  build: QueuedBuild['build'];
  /** False: a build of this project and kind was already queued — the existing row, nothing re-ingested (§6.4). */
  created: boolean;
  pulled: number;
  errors: string[];
}

export interface TriggerOptions {
  registry?: ControlPlane | null;
  fetchImpl?: typeof fetch;
}

/** §6.4: the manual trigger — the event, the site's rows, the pull; one project. */
export async function triggerProject(reader: Reader, slug: string, options: TriggerOptions = {}): Promise<TriggerResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const registry = options.registry === undefined ? controlPlane() : options.registry;
  const project = (await listProjects()).find((candidate) => candidate.slug === slug);
  // The one 404 for a project the caller may not name (K2's shape).
  if (!project) throw new TriggerError(404, 'not found');
  const registryId = registryIdOf(project);
  if (registryId === null) throw new TriggerError(409, `project ${slug} is not projected by the control plane yet`);
  if (!registry) throw new TriggerError(503, 'the control plane is not configured');

  // §6.1: the event first — the registry writes the builds row and its two rows in one transaction.
  const event: BuildEvent = { type: 'build_queued', project_id: registryId, kind: 'ingest', trigger: 'manual', mode: 'server' };
  let queued: QueuedBuild;
  try {
    queued = await queueBuildEvent(registry, event, fetchImpl);
  } catch (error) {
    if (error instanceof ControlPlaneError && (error.status === 404 || error.status === 409)) {
      throw new TriggerError(409, `the control plane does not know project ${slug}`);
    }
    throw error;
  }
  // K12: the site's rows before the ingest — a failed audit insert refuses the step.
  await recordTrigger(reader, {
    projectId: project.id,
    project: slug,
    trigger: 'manual',
    buildId: queued.build.id,
    created: queued.created,
  });
  const result: TriggerResult = { project, build: queued.build, created: queued.created, pulled: 0, errors: [] };
  // §6.4: rate-limited — a build of this kind is queued; the second request returns that row.
  if (!queued.created) return result;

  const sources = (await listSyncSources()).filter((source) => source.project_id === project.id);
  const fetches = fetchBudget();
  for (const source of sources) {
    try {
      await pullSource(source, registryId, registry, fetchImpl, fetches);
      result.pulled += 1;
    } catch (error) {
      result.errors.push(`${source.repo}: ${message(error)}`);
      console.error(`sync ${source.repo}:`, error);
    }
    await markSourceRun(source.id, source.project_id);
  }
  return result;
}
