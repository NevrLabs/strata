/**
 * N3 — the tick and the manual trigger: the two things that start a server site's pull
 * (design v0.8 §6.1, §6.3, §6.4; L2, L6; K12, K15).
 *
 * The tick is one unit per site. The audit retention runs first, whenever `AUDIT_RETENTION_DAYS`
 * is set — no host call and no lease (L6, §6.3) — whatever the site's sources. Then, if the site
 * has a control plane, it takes the site's lease in the registry — §4.1's `site_lease`, keyed by
 * site (F11) — so the Workers cron and the Bun timer, or two isolates, never tick one site: a
 * held lease means "busy", and the tick returns without touching a source. Under the lease it
 * runs every pull source row: the source's project names a registry project
 * (`projects.registry_id`), the registry releases that project's credential to this site and
 * audits `credential_release` (§3.3), `syncConfig` is built from it and held in memory for the
 * tick only, and the reconcile runs as it always has — one fetch budget shared across the
 * sources, one source failing never blocks the rest. The lease is released in `finally`, so a
 * failed tick frees it too.
 *
 * The whole tick is bounded (M1): one signal — the caller's stop and a deadline — rides on the
 * fetch budget and on every control-plane call, so a fetch that never answers ends at the
 * deadline and `stop()` on the Bun timer returns inside the shutdown window instead of waiting
 * on it. A tick that stopped early — at its deadline, by a stop, or with its budget too low — is not
 * an error of the tick; each source it never started is recorded as not run, and reported.
 *
 * The manual trigger (§6.4) is the same pull for one project, bookended by two events: the
 * `build_queued` that writes the registry's `builds` row — one queued build per project and kind,
 * so a second request while one is in flight is the 409 — and the `build_finished` that moves it
 * to its terminal state (`active`, or `failed`), however the ingest ended. Between them, the
 * site's `project_trigger` and `build_queued` rows (K12: a failed audit insert refuses the
 * ingest, and is itself reported as the build's failure). Nothing in the registry reaps a
 * `queued` build (design v0.8 §2.2 covers `staged` and `running`), so the trigger ends the ones
 * it can: the row behind a lost queue answer, and a row still queued past `STALE_QUEUED_MS`. An
 * upload or WYSIWYG project has no pull source and re-ingests nothing. The legacy env-trio pull
 * of `./worker/pull` (`src/worker.ts`) is not this tick: it stays as it is until the cutover
 * (§10).
 */
import { auditRetentionDays, AuditRefused, purgeAudit, recordTrigger, triggerRecorded } from '../store/audit';
import {
  ControlPlaneError,
  controlPlane,
  finishBuildEvent,
  queueBuildEvent,
  releasePullCredential,
  releaseTickLease,
  takeTickLease,
  tickHolder,
  type BuildEvent,
  type BuildFinishedEvent,
  type ControlPlane,
  type QueuedBuild,
} from '../store/control-plane';
import { listProjects, type Project } from '../store/projects';
import { listSyncSources, markSourceRun, type SyncSource } from '../store/sync';
import type { Reader } from '../store/types';
import { fetchBudget, MAX_FETCHES, type FetchBudget } from './github';
import { reconcileSource } from './reconcile';

/** §6.3: one timer per site, every ten minutes — the Workers cron's period. */
export const TICK_INTERVAL_MS = 10 * 60 * 1000;

/**
 * The tick's lease TTL (a lane value). A tick is seconds — a token, a tree and at most 45
 * fetches per source — so five minutes outlives any live tick, and a dead tick's lease ends
 * well before the next tick, which would otherwise skip its turn.
 */
export const TICK_LEASE_SECONDS = 300;

/**
 * M1: the tick's deadline. Far above a healthy tick (45 fetches of a few hundred milliseconds
 * each, shared across the sources) and far below the cron's quarter hour, so a fetch that never
 * answers cannot hold the timer's slot for good ("skip if busy"); the Bun timer's `stop()` does
 * not wait for it — it aborts the signal.
 */
export const TICK_DEADLINE_MS = 3 * 60 * 1000;

/**
 * M1: the lease release's own bound. It cannot carry the tick's signal, which a stop has already
 * aborted, and `stop()` waits for it, so it stays well inside the Bun server's five-second probe.
 */
export const RELEASE_TIMEOUT_MS = 2_000;

/**
 * §6.4: a server ingest still `queued` after this long has no trigger left to end it (a lane
 * value: the design's activation deadline, fifteen minutes). A trigger's pull ends at
 * `TICK_DEADLINE_MS`, so none is still fetching by then.
 */
export const STALE_QUEUED_MS = 15 * 60 * 1000;

export interface TickOptions {
  /** The control plane; the default is the site's (`STRATA_REGISTRY_URL` and the site token). */
  registry?: ControlPlane | null;
  /** The retention setting; the default is the site's `AUDIT_RETENTION_DAYS` (null: kept). */
  retentionDays?: number | null;
  fetchImpl?: typeof fetch;
  /** Names the lease's holder: `cloudflare` or `bun`. */
  runtime?: string;
  /** The caller's stop (the Bun timer's `stop()`); either it or the deadline ends the tick. */
  signal?: AbortSignal;
  deadlineMs?: number;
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

/** M1: the tick's one signal — the caller's stop and the deadline, whichever fires first. */
const tickSignal = (options: TickOptions): AbortSignal => {
  const deadline = AbortSignal.timeout(options.deadlineMs ?? TICK_DEADLINE_MS);
  return options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
};

/** Why a tick's signal aborted, in the report's words. */
const aborted = (signal: AbortSignal): string =>
  signal.reason instanceof Error && signal.reason.name === 'TimeoutError' ? 'the tick deadline passed' : 'the tick was stopped';

/** A registry project id as the projection carries it (`registry_id` is untyped there). */
const registryIdOf = (project: Project): number | null => {
  const id = Number(project.registry_id);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
};

/** §6.3: one tick — the retention, the lease, every pull source, the release. */
export async function tick(options: TickOptions = {}): Promise<TickReport> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const registry = options.registry === undefined ? controlPlane() : options.registry;
  const days = options.retentionDays === undefined ? auditRetentionDays() : options.retentionDays;
  const report: TickReport = { retention: null, lease: 'no-registry', sources: 0, pulled: 0, errors: [] };
  // L6: the step runs only when the install set a window; unset keeps every row. It needs no
  // control plane and no lease (§6.3), so it comes before both.
  if (days !== null) report.retention = { days, deleted: (await purgeAudit(days)).deleted };
  if (!registry || options.signal?.aborted) return report;

  const signal = tickSignal(options);
  const lease = await takeTickLease(registry, tickHolder(options.runtime ?? 'site'), TICK_LEASE_SECONDS, fetchImpl, signal);
  if (lease === null) {
    report.lease = 'held';
    return report;
  }
  report.lease = 'taken';
  try {
    await pullSources(registry, report, fetchImpl, signal);
  } finally {
    // M1: not the tick's signal — a deadline or a stop has already aborted it, and a release
    // that carries it would never reach the registry (R2-3); its own, short one.
    await releaseTickLease(registry, lease, fetchImpl, AbortSignal.timeout(RELEASE_TIMEOUT_MS)).catch((error: unknown) => {
      console.error('tick: the site lease was not released; it ends with its TTL', error);
    });
  }
  return report;
}

/**
 * The fetches a pull needs before its first file: the installation token, the branch head and the
 * tree (`reconcileSource`). The credential release is the registry's and is not budgeted.
 */
const PULL_MIN_FETCHES = 3;

/**
 * R2-P4 N3: why a pull starts no further source — too little of its fetch budget is left to fund
 * a pull, or its signal has aborted — and `null` while it may. A source it never starts keeps its
 * turn.
 */
const noFurtherStart = (fetches: FetchBudget): string | null => {
  if (fetches.remaining < PULL_MIN_FETCHES) return 'too little of the fetch budget was left';
  if (!fetches.signal?.aborted) return null;
  const reason: unknown = fetches.signal.reason;
  return reason instanceof Error && reason.name === 'TimeoutError' ? 'the deadline passed' : 'the tick was stopped';
};

/** One report line for each source a pull never started. */
const notStarted = (sources: readonly SyncSource[], reason: string): string[] =>
  sources.map((source) => `${source.repo}: not started, ${reason}`);

/** Every pull source row under one fetch budget (§6: one cap per tick), least recently run first. */
async function pullSources(registry: ControlPlane, report: TickReport, fetchImpl: typeof fetch, signal: AbortSignal): Promise<void> {
  const sources = await listSyncSources();
  report.sources = sources.length;
  if (sources.length === 0) return;
  const registryIds = new Map((await listProjects()).map((project) => [project.id, registryIdOf(project)]));
  const fetches = fetchBudget(MAX_FETCHES, signal);
  for (const [index, source] of sources.entries()) {
    const reason = noFurtherStart(fetches);
    if (reason !== null) {
      // The Workers cron discards the report, so each line is logged too.
      for (const line of notStarted(sources.slice(index), reason)) {
        report.errors.push(line);
        console.error(line);
      }
      break;
    }
    const registryId = registryIds.get(source.project_id) ?? null;
    try {
      if (registryId === null) throw new Error('the project has no registry id; its credential cannot be released');
      await pullSource(source, registryId, registry, fetchImpl, fetches);
      report.pulled += 1;
    } catch (error) {
      report.errors.push(`${source.repo}: ${fetches.signal?.aborted ? aborted(fetches.signal) : message(error)}`);
      console.error(`sync ${source.repo}:`, error);
    }
    await markSourceRun(source.id, source.project_id);
  }
}

/**
 * §6.3: one source — the registry releases its project's credential (audited there), then the
 * reconcile; both under the tick's signal (M1).
 */
export async function pullSource(
  source: SyncSource,
  registryProjectId: number,
  registry: ControlPlane,
  fetchImpl: typeof fetch = fetch,
  fetches: FetchBudget = fetchBudget(),
): Promise<void> {
  const cfg = await releasePullCredential(registry, registryProjectId, fetchImpl, fetches.signal);
  await reconcileSource(source, cfg, fetchImpl, fetches);
}

/** A refusal the trigger route answers with its status; anything else propagates. */
export class TriggerError extends Error {
  constructor(
    readonly status: 404 | 409 | 503,
    message: string,
    /** The in-flight build, on the 409: the design's "a second request returns the existing row" (§6.4). */
    readonly build?: QueuedBuild['build'],
  ) {
    super(message);
    this.name = 'TriggerError';
  }
}

export interface TriggerResult {
  project: Project;
  /** The registry's row once the ingest ended: `active`, or `failed`. */
  build: QueuedBuild['build'];
  created: boolean;
  pulled: number;
  errors: string[];
}

export interface TriggerOptions {
  registry?: ControlPlane | null;
  fetchImpl?: typeof fetch;
  deadlineMs?: number;
}

/**
 * §6.4: `build_queued`'s answer was lost, and the build's id with it: the registry may hold a
 * queued row no one will end. The event sent again answers the queued row, and a row no trigger
 * here recorded is one no one was answered — it is ended `failed`. A recorded one is another
 * trigger's, in flight: left alone. Best effort: what this cannot end goes stale.
 */
async function endLostBuild(
  reader: Reader,
  registry: ControlPlane,
  event: BuildEvent,
  fetchImpl: typeof fetch,
): Promise<void> {
  try {
    const { build } = await queueBuildEvent(registry, event, fetchImpl);
    if (await triggerRecorded(reader, build.id)) return;
    await finishBuildEvent(registry, { type: 'build_finished', build_id: build.id, state: 'failed', error_category: 'trigger_failed' }, fetchImpl);
  } catch (error) {
    console.error('trigger: the build behind a lost queue answer was not ended', error);
  }
}

/** A queued build older than the deadline; `created_at` is the registry's `datetime('now')`, UTC. */
const isStale = (build: QueuedBuild['build']): boolean =>
  Date.now() - Date.parse(`${build.created_at.replace(' ', 'T')}Z`) > STALE_QUEUED_MS;

/**
 * §6.4: the manual trigger — the event, the site's rows, the pull, the completion event; one
 * project. Every way the ingest can end is reported to the registry, so its row never stays
 * `queued` by accident (B2): a success is `active`, a failed pull or a refused audit insert is
 * `failed`, and the next trigger of the project queues a new build and runs again.
 */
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
  const queue = async (): Promise<QueuedBuild> => {
    try {
      return await queueBuildEvent(registry, event, fetchImpl);
    } catch (error) {
      if (error instanceof ControlPlaneError && (error.status === 404 || error.status === 409)) {
        throw new TriggerError(409, `the control plane does not know project ${slug}`);
      }
      if (error instanceof ControlPlaneError && error.status >= 500) await endLostBuild(reader, registry, event, fetchImpl);
      throw error;
    }
  };
  let queued = await queue();
  // The one-at-a-time gate: a build no one is left to end does not hold it for good.
  if (!queued.created && isStale(queued.build)) {
    const stale: BuildFinishedEvent = { type: 'build_finished', build_id: queued.build.id, state: 'failed', error_category: 'stale_queued' };
    // A refusal (another trigger ended it first) is settled by asking again.
    await finishBuildEvent(registry, stale, fetchImpl).catch((error: unknown) => console.error('trigger: a stale build was not ended', error));
    queued = await queue();
  }
  // §6.4: one build of the project and kind at a time — a queued one is in flight, and this
  // request re-ingests nothing; it ends when the site reports it, and then a trigger runs again.
  if (!queued.created) {
    throw new TriggerError(409, `a build of project ${slug} is in flight (build ${queued.build.id}); trigger again once it ends`, queued.build);
  }
  let ended = false;
  let failure: BuildFinishedEvent['error_category'] = null;
  const end = async (
    state: BuildFinishedEvent['state'],
    error_category: BuildFinishedEvent['error_category'],
  ): Promise<QueuedBuild['build']> => {
    const build = await finishBuildEvent(registry, { type: 'build_finished', build_id: queued.build.id, state, error_category }, fetchImpl);
    ended = true;
    return build;
  };

  const result: TriggerResult = { project, build: queued.build, created: true, pulled: 0, errors: [] };
  try {
    // K12: the site's rows before the ingest — a failed audit insert refuses the step, and the
    // refusal is the build's end: reported, never left queued.
    try {
      await recordTrigger(reader, { projectId: project.id, project: slug, trigger: 'manual', buildId: queued.build.id, created: true });
    } catch (error) {
      failure = 'audit_refused';
      await end('failed', 'audit_refused').catch((failureError: unknown) =>
        console.error('trigger: the build end was not reported', failureError),
      );
      throw error;
    }

    const sources = (await listSyncSources()).filter((source) => source.project_id === project.id);
    // The tick's bound on the pull too: a live ingest is over long before `STALE_QUEUED_MS`.
    const fetches = fetchBudget(MAX_FETCHES, AbortSignal.timeout(options.deadlineMs ?? TICK_DEADLINE_MS));
    for (const [index, source] of sources.entries()) {
      // As the tick — and a build that did not pull every source is not `active`.
      const reason = noFurtherStart(fetches);
      if (reason !== null) {
        failure ??= 'pull_failed';
        result.errors.push(...notStarted(sources.slice(index), reason));
        break;
      }
      try {
        await pullSource(source, registryId, registry, fetchImpl, fetches);
        result.pulled += 1;
      } catch (error) {
        if (error instanceof AuditRefused) failure = 'audit_refused';
        else if (failure === null) failure = 'pull_failed';
        result.errors.push(`${source.repo}: ${message(error)}`);
        console.error(`sync ${source.repo}:`, error);
      }
      await markSourceRun(source.id, source.project_id);
    }
    // The completion event: the registry's row leaves `queued` for how this ingest ended. A
    // control plane that cannot record it is the caller's to know (the route answers 502), and
    // the finally below ends the build as failed rather than leaving it queued (R2-2).
    try {
      result.build = await end(failure === null ? 'active' : 'failed', failure);
      return result;
    } catch (error) {
      if (failure === null) failure = 'completion_failed';
      throw error;
    }
  } catch (error) {
    if (failure === null) failure = 'trigger_failed';
    throw error;
  } finally {
    if (!ended) {
      await end('failed', failure ?? 'trigger_failed').catch((failureError: unknown) =>
        console.error('trigger: the build end was not reported', failureError),
      );
    }
  }
}
