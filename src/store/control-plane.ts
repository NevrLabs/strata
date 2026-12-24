/**
 * N3 — the site's side of the control plane's service API (design v0.8 §3.1 559-564, L2, §3.3
 * 605, §6.1 815-820, §6.3). A server site holds no registry binding (L3); it reaches the
 * registry over HTTP with its own `OPERATOR_TOKEN` (K15, verified there against
 * `sites.operator_token_sha256`) for three things: the site lease that keeps two runtimes from
 * ticking one site, the pull credential released per registry project, and the events that bookend
 * a build — `build_queued`, which becomes a `builds` row, and `build_finished`, which ends it.
 * HTTP only, no D1; it lives in the store because K1 keeps
 * every `env` read here (`STRATA_REGISTRY_URL` and the token).
 *
 * Settings: `STRATA_REGISTRY_URL` — the control plane's origin, with or without a trailing
 * slash. Unset, the site has no control plane: it pulls nothing and queues nothing (K15: nothing
 * to authenticate with); the retention step still runs, needing neither (§6.3, L6).
 */
import { env } from 'cloudflare:workers';

import { randomToken } from '../auth/cookies';
import type { GitHubConfig } from '../sync/github';
import { operatorToken } from './import';

export interface ControlPlane {
  /** The control plane's origin, no trailing slash. */
  url: string;
  /** The site's own operator token (L2), sent as the bearer on every call. */
  token: string;
}

/** Null: `STRATA_REGISTRY_URL` or the site token is unset — the site cannot reach a registry. */
export function controlPlane(): ControlPlane | null {
  // The Bun env (R3's list) does not carry the URL yet; the Bun entry mirrors it in.
  const url = (env as unknown as { STRATA_REGISTRY_URL?: string }).STRATA_REGISTRY_URL;
  const token = operatorToken();
  return url && token ? { url: url.replace(/\/+$/, ''), token } : null;
}

/**
 * A bound on every call made outside a tick — the trigger route's — so no request hangs on the
 * control plane. It is **not** a shutdown bound: ten seconds is past the Bun server's five-second
 * probe, which is why a tick passes its own signal instead (M1, `tick`): its deadline, and the
 * stop its timer aborts, so `stop()` returns inside the probe's window.
 */
export const CONTROL_PLANE_TIMEOUT_MS = 10_000;

/**
 * A call that did not give the site what it needed. `status` is the registry's answer, or 502
 * when there was none to use: unreachable, out of time, or not JSON. So a `status` of 500 or
 * above means the site cannot know whether the registry committed; below it, it refused.
 */
export class ControlPlaneError extends Error {
  constructor(
    readonly status: number,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'ControlPlaneError';
  }
}

async function call(
  plane: ControlPlane,
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  body?: unknown,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<unknown> {
  const unanswered = (cause: unknown): never => {
    throw new ControlPlaneError(502, `the control plane gave no usable answer to ${method} ${path}`, { cause });
  };
  const response = await fetchImpl(`${plane.url}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${plane.token}`,
      accept: 'application/json',
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    // A caller's own signal (a tick's deadline and stop, the release's bound) bounds its call;
    // any other call gets the fixed timeout.
    signal: signal ?? AbortSignal.timeout(CONTROL_PLANE_TIMEOUT_MS),
  }).catch(unanswered);
  // The status alone: a body is never echoed into a log or an answer (K15).
  if (!response.ok) throw new ControlPlaneError(response.status, `the control plane answered ${response.status} to ${method} ${path}`);
  return response.json().catch(unanswered);
}

/** A lease this tick holds: the registry's fencing epoch names it on release (§4.1). */
export interface TickLease {
  holder: string;
  epoch: number;
  expiresAt: number;
}

/** A holder name unique to one tick, so a stale tick can never release a successor's lease. */
export const tickHolder = (runtime: string): string => `tick-${runtime}-${randomToken()}`;

/**
 * §6.3: take the site's lease for the tick. Null means held — another tick (the other runtime,
 * or an isolate that is still running) has it, and this one skips (§6.3 "skip if busy"). Any
 * other refusal propagates: the tick did not start.
 */
export async function takeTickLease(
  plane: ControlPlane,
  holder: string,
  ttlSeconds: number,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<TickLease | null> {
  try {
    const lease = (await call(
      plane,
      'POST',
      '/_strata/c/registry/sites/self/lease',
      { holder, ttl: ttlSeconds },
      fetchImpl,
      signal,
    )) as { epoch?: unknown; expires_at?: unknown };
    if (typeof lease.epoch !== 'number' || typeof lease.expires_at !== 'number') {
      throw new ControlPlaneError(502, 'the control plane answered a lease without an epoch');
    }
    return { holder, epoch: lease.epoch, expiresAt: lease.expires_at };
  } catch (error) {
    if (error instanceof ControlPlaneError && error.status === 409) return null;
    throw error;
  }
}

/** §4.1: release by holder and epoch — a lease this tick no longer owns is not released (409), which is logged, never retried. */
export async function releaseTickLease(
  plane: ControlPlane,
  lease: Pick<TickLease, 'holder' | 'epoch'>,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<void> {
  await call(plane, 'DELETE', '/_strata/c/registry/sites/self/lease', { holder: lease.holder, epoch: lease.epoch }, fetchImpl, signal);
}

/**
 * §3.3: the pull credential of one registry project (the site's `projects.registry_id`), which
 * the registry audited `credential_release` before answering. Held in memory for the tick only.
 */
export async function releasePullCredential(
  plane: ControlPlane,
  registryProjectId: number,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<GitHubConfig> {
  const released = (await call(
    plane,
    'GET',
    `/_strata/c/registry/sites/self/projects/${registryProjectId}/credential`,
    undefined,
    fetchImpl,
    signal,
  )) as Record<string, unknown>;
  const { app_id, private_key, installation_id } = released;
  if (typeof app_id !== 'string' || typeof private_key !== 'string' || typeof installation_id !== 'string') {
    throw new ControlPlaneError(502, 'the released credential is malformed');
  }
  return { appId: app_id, privateKey: private_key, installationId: installation_id };
}

/** §6.1: the one event a server site sends — a change wants a build. `mode` is the site's own. */
export interface BuildEvent {
  type: 'build_queued';
  /** The registry's project id (the site projection's `registry_id`); null for the site itself. */
  project_id: number | null;
  kind: 'ingest' | 'site' | 'deploy';
  trigger: 'push' | 'pull' | 'manual' | 'publish' | 'upload' | 'code_commit';
  mode: 'static' | 'server';
}

/** The registry's `builds` row as the site needs it: the id to name, and whether this event wrote it. */
export interface QueuedBuild {
  build: { id: number; state: string; kind: string; trigger: string; created_at: string };
  /** False: a build of this project and kind was already queued — the existing row, nothing written (§6.4). */
  created: boolean;
}

export async function queueBuildEvent(
  plane: ControlPlane,
  event: BuildEvent,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<QueuedBuild> {
  const answer = (await call(plane, 'POST', '/_strata/c/registry/sites/self/events', event, fetchImpl, signal)) as QueuedBuild;
  if (typeof answer?.created !== 'boolean' || typeof answer.build?.id !== 'number') {
    throw new ControlPlaneError(502, 'the control plane answered an event without a build');
  }
  return answer;
}

/**
 * §6.4 (N3 fix 1, B2): how the site's own ingest of one queued build ended — the completion
 * event. The registry moves the `builds` row to a terminal state in the same transaction as its
 * audit row (O7: the build state of record lives there): `active` when every source ingested,
 * `failed` otherwise — the design's two terminal states for a server ingest (§4.2's `state`
 * list; there is no `ingested`). `error_category` is a category, never a message (K15): the
 * site's audit row could not be written (`audit_refused`), a source's pull failed
 * (`pull_failed`), the trigger failed after queueing or lost the queue's answer
 * (`trigger_failed`), the completion event could not be delivered (`completion_failed`), or a
 * later trigger found the row still queued past its deadline (`stale_queued`). Until this lands
 * the row stays `queued`, and the registry answers the next trigger of the project 409 — in
 * flight.
 */
export interface BuildFinishedEvent {
  type: 'build_finished';
  build_id: number;
  state: 'active' | 'failed';
  error_category: 'audit_refused' | 'pull_failed' | 'trigger_failed' | 'completion_failed' | 'stale_queued' | null;
}

/** The registry's row after the completion event: the state it moved to. */
export async function finishBuildEvent(
  plane: ControlPlane,
  event: BuildFinishedEvent,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<QueuedBuild['build']> {
  const build = (await call(plane, 'POST', '/_strata/c/registry/sites/self/events', event, fetchImpl, signal)) as QueuedBuild['build'];
  if (typeof build?.id !== 'number' || typeof build.state !== 'string') {
    throw new ControlPlaneError(502, 'the control plane answered a completion without a build');
  }
  return build;
}
