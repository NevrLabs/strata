/**
 * R2 — the registry API's routes (design v0.8 §3.1 555-563, L2, L12; K7, K15; D7).
 * Bearer only, one kind per route: the CLI's bearer on the build row and
 * `sites.create`; a site's own operator token on `sites/self` — and, N3
 * (§3.1 559-564, §3.3, §6.1), on the three routes a site calls for itself: its
 * lease (`sites/self/lease`), its pull credential
 * (`sites/self/projects/<id>/credential`) and its build event
 * (`sites/self/events`).
 * `/_strata/mcp` answers 401 for every method (C3 lands its transport), and
 * everything else under `/_strata/c/` is the one 404.
 */
import { getBuild } from '../store/registry/builds';
import { releaseLease, takeLease } from '../store/registry/deploys';
import { getProject } from '../store/registry/projects';
import { finishBuild, queueBuildOnce, releasePullCredential, type FinishBuildInput } from '../store/registry/site-events';
import { createSite, getSite, type CreateSiteInput } from '../store/registry/sites';
import {
  RegistryError,
  requirePerm,
  type BuildKind,
  type BuildMode,
  type BuildTrigger,
  type RestrictedMode,
  type SiteHome,
  type SiteRuntime,
  type SiteTarget,
} from '../store/registry/types';

import { authenticateRegistryRequest } from './auth';
import type { ControlEnv } from './env';
import { jsonNotFound, jsonResponse, jsonUnauthorized, methodNotAllowed, parseId } from './http';

const RUNTIMES: readonly SiteRuntime[] = ['cloudflare', 'bun'];
const TARGETS: readonly SiteTarget[] = ['auto', 's3', 'cloudflare', 'docker'];
const HOMES: readonly SiteHome[] = ['docs', 'site'];
const MODES: readonly RestrictedMode[] = ['hidden', 'teaser'];
const BUILD_KINDS: readonly BuildKind[] = ['ingest', 'site', 'deploy'];
const BUILD_TRIGGERS: readonly BuildTrigger[] = ['push', 'pull', 'manual', 'publish', 'upload', 'code_commit'];
const BUILD_MODES: readonly BuildMode[] = ['static', 'server'];
/** §4.1: the lease's longest TTL is the switching bound — the activation deadline, 15 minutes. */
const MAX_SITE_LEASE_TTL = 900;
const MAX_HOLDER = 100;

function optionalString(value: unknown, field: string): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== 'string') throw new RegistryError(400, `${field} must be a string`);
  return value;
}

function optionalEnum<T extends string>(value: unknown, field: string, allowed: readonly T[]): T | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !allowed.includes(value as T)) {
    throw new RegistryError(400, `${field} must be one of ${allowed.join(', ')}`);
  }
  return value as T;
}

function requiredEnum<T extends string>(value: unknown, field: string, allowed: readonly T[]): T {
  const parsed = optionalEnum(value, field, allowed);
  if (parsed === undefined) throw new RegistryError(400, `${field} must be one of ${allowed.join(', ')}`);
  return parsed;
}

/** A JSON object body, or null for anything else (not JSON, not an object). */
async function readObject(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const parsed: unknown = await request.json();
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** N3 (§6.1): the one event a site sends — `build_queued` for one of its projects (or itself). */
export function parseBuildEvent(body: Record<string, unknown>): {
  project_id: number | null;
  kind: BuildKind;
  trigger: BuildTrigger;
  mode: BuildMode;
} {
  if (body.type !== 'build_queued') throw new RegistryError(400, 'type must be build_queued');
  const projectId = body.project_id === undefined || body.project_id === null ? null : body.project_id;
  if (projectId !== null && (typeof projectId !== 'number' || !Number.isSafeInteger(projectId) || projectId < 1)) {
    throw new RegistryError(400, 'project_id must be a positive integer or null');
  }
  return {
    project_id: projectId,
    kind: requiredEnum(body.kind, 'kind', BUILD_KINDS),
    trigger: requiredEnum(body.trigger, 'trigger', BUILD_TRIGGERS),
    mode: requiredEnum(body.mode, 'mode', BUILD_MODES),
  };
}

/**
 * N3 fix 1 (§6.4): the completion event — one of the site's queued builds, and how its ingest
 * ended. `error_category` is a short category, never a message (K15).
 */
export function parseBuildFinished(body: Record<string, unknown>): FinishBuildInput {
  if (typeof body.build_id !== 'number' || !Number.isSafeInteger(body.build_id) || body.build_id < 1) {
    throw new RegistryError(400, 'build_id must be a positive integer');
  }
  if (body.state !== 'active' && body.state !== 'failed') throw new RegistryError(400, 'state must be active or failed');
  const category = body.error_category ?? null;
  if (category !== null && (typeof category !== 'string' || category.length > 64)) {
    throw new RegistryError(400, 'error_category must be a short string or null');
  }
  return { build_id: body.build_id, state: body.state, error_category: category };
}

/**
 * The input R1's `createSite` takes: registration only — no provisioning step
 * and `provisioned_at` stays NULL (§11 R2).
 */
export function parseCreateSite(body: unknown): CreateSiteInput {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new RegistryError(400, 'expected a JSON object');
  }
  const input = body as Record<string, unknown>;
  if (typeof input.slug !== 'string' || input.slug.trim() === '') throw new RegistryError(400, 'slug is required');
  if (typeof input.name !== 'string' || input.name.trim() === '') throw new RegistryError(400, 'name is required');
  const runtime = optionalEnum(input.runtime, 'runtime', RUNTIMES);
  if (runtime === undefined) throw new RegistryError(400, 'runtime must be cloudflare or bun');
  const operatorTokenSha256 = optionalString(input.operator_token_sha256, 'operator_token_sha256');
  if (typeof operatorTokenSha256 === 'string') {
    throw new RegistryError(400, 'operator_token_sha256 is installed by provisioning, not accepted at registration');
  }
  return {
    slug: input.slug,
    name: input.name,
    runtime,
    target: optionalEnum(input.target, 'target', TARGETS),
    domain: optionalString(input.domain, 'domain'),
    repo: optionalString(input.repo, 'repo'),
    push_subject: optionalString(input.push_subject, 'push_subject'),
    push_audience: optionalString(input.push_audience, 'push_audience'),
    home: optionalEnum(input.home, 'home', HOMES),
    restricted_mode: optionalEnum(input.restricted_mode, 'restricted_mode', MODES),
    db_ref: optionalString(input.db_ref, 'db_ref'),
    files_ref: optionalString(input.files_ref, 'files_ref'),
    oidc_issuer: optionalString(input.oidc_issuer, 'oidc_issuer'),
    oidc_client_ref: optionalString(input.oidc_client_ref, 'oidc_client_ref'),
    operator_token_sha256: operatorTokenSha256,
  };
}

export async function registryRoute(request: Request, env: ControlEnv, pathname: string): Promise<Response> {
  try {
    const auth = await authenticateRegistryRequest(request, env);
    if (!auth) return jsonUnauthorized();

    if (pathname === '/_strata/c/registry/sites/self') {
      if (request.method !== 'GET') return methodNotAllowed('GET');
      if (auth.kind !== 'site') return jsonUnauthorized();
      const site = await getSite(auth.operator, auth.siteId);
      return site ? jsonResponse(site) : jsonNotFound();
    }

    if (pathname === '/_strata/c/registry/sites') {
      if (request.method !== 'POST') return methodNotAllowed('POST');
      if (auth.kind !== 'cli') return jsonUnauthorized();
      requirePerm(auth.operator, 'site:create');
      let body: unknown;
      try {
        body = await request.json();
      } catch {
        return jsonResponse({ error: 'expected a JSON body' }, 400);
      }
      const site = await createSite(auth.operator, parseCreateSite(body));
      return jsonResponse(site, 201);
    }

    const build = pathname.match(/^\/_strata\/c\/registry\/builds\/([^/]+)$/);
    if (build) {
      if (request.method !== 'GET') return methodNotAllowed('GET');
      if (auth.kind !== 'cli') return jsonUnauthorized();
      requirePerm(auth.operator, 'build:run');
      const id = parseId(build[1]);
      if (id === null) return jsonNotFound();
      const row = await getBuild(auth.operator, id);
      return row ? jsonResponse(row) : jsonNotFound();
    }

    // N3 (§3.1 559-564): the three routes a site calls with its own token.
    if (pathname === '/_strata/c/registry/sites/self/lease') {
      if (request.method !== 'POST' && request.method !== 'DELETE') return methodNotAllowed('POST, DELETE');
      if (auth.kind !== 'site') return jsonUnauthorized();
      const body = await readObject(request);
      if (body === null) return jsonResponse({ error: 'expected a JSON object' }, 400);
      const holder = body.holder;
      if (typeof holder !== 'string' || holder === '' || holder.length > MAX_HOLDER) {
        return jsonResponse({ error: `holder must be a string of 1-${MAX_HOLDER} characters` }, 400);
      }
      if (request.method === 'POST') {
        // §6.3: a site's tick takes its own lease; a live one answers 409 and the tick skips.
        const ttl = body.ttl;
        if (typeof ttl !== 'number' || !Number.isInteger(ttl) || ttl < 1 || ttl > MAX_SITE_LEASE_TTL) {
          return jsonResponse({ error: `ttl must be a whole number of 1-${MAX_SITE_LEASE_TTL} seconds` }, 400);
        }
        const lease = await takeLease(auth.operator, auth.siteId, holder, ttl);
        return jsonResponse({ epoch: lease.epoch, expires_at: lease.expires_at });
      }
      const epoch = body.epoch;
      if (typeof epoch !== 'number' || !Number.isInteger(epoch) || epoch < 1) {
        return jsonResponse({ error: 'epoch must be a positive integer' }, 400);
      }
      await releaseLease(auth.operator, auth.siteId, holder, epoch);
      return jsonResponse({ released: true });
    }

    // §3.3: the pull credential of one of the site's own projects, released and audited there.
    const credential = pathname.match(/^\/_strata\/c\/registry\/sites\/self\/projects\/([^/]+)\/credential$/);
    if (credential) {
      if (request.method !== 'GET') return methodNotAllowed('GET');
      if (auth.kind !== 'site') return jsonUnauthorized();
      const id = parseId(credential[1]);
      // K15: an unknown project is the one 404, as another site's is (the store's rule).
      if (id === null) return jsonNotFound();
      return jsonResponse(await releasePullCredential(auth.operator, auth.siteId, id));
    }

    if (pathname === '/_strata/c/registry/sites/self/events') {
      if (request.method !== 'POST') return methodNotAllowed('POST');
      if (auth.kind !== 'site') return jsonUnauthorized();
      const body = await readObject(request);
      if (body === null) return jsonResponse({ error: 'expected a JSON object' }, 400);
      // N3 fix 1 (§6.4): the completion event ends one of this site's queued builds (K15: the
      // store's one 404 for an unknown or foreign build; a build that already ended is the 409).
      if (body.type === 'build_finished') return jsonResponse(await finishBuild(auth.operator, auth.siteId, parseBuildFinished(body)));
      const event = parseBuildEvent(body);
      // K15: a project that is not this site's is the one 404, never a 403 that names it.
      if (event.project_id !== null) {
        const project = await getProject(auth.operator, event.project_id);
        if (!project || project.site_id !== auth.siteId) return jsonNotFound();
      }
      const { build, created } = await queueBuildOnce(auth.operator, { site_id: auth.siteId, ...event });
      // §6.1: one queued build per project and kind — the second event returns that row (200).
      return jsonResponse({ build, created }, created ? 201 : 200);
    }

    return jsonNotFound();
  } catch (error) {
    if (!(error instanceof RegistryError)) throw error;
    if (error.status === 404) return jsonNotFound();
    return jsonResponse({ error: error.message }, error.status);
  }
}
