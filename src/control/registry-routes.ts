/**
 * R2 — the registry API's five routes (design v0.8 §3.1 555-563, L2, L12;
 * K7, K15; D7). Bearer only, one kind per route: the CLI's bearer on the build
 * row and `sites.create`; a site's own operator token on `sites/self`.
 * `/_strata/mcp` answers 401 for every method (C3 lands its transport), and
 * everything else under `/_strata/c/` is the one 404.
 */
import { getBuild } from '../store/registry/builds';
import { createSite, getSite, type CreateSiteInput } from '../store/registry/sites';
import { RegistryError, requirePerm, type RestrictedMode, type SiteHome, type SiteRuntime, type SiteTarget } from '../store/registry/types';

import { authenticateRegistryRequest } from './auth';
import type { ControlEnv } from './env';
import { jsonNotFound, jsonResponse, jsonUnauthorized, methodNotAllowed, parseId } from './http';
import { buildsIngestRoute } from './registry-builds-ingest';

const RUNTIMES: readonly SiteRuntime[] = ['cloudflare', 'bun'];
const TARGETS: readonly SiteTarget[] = ['auto', 's3', 'cloudflare', 'docker'];
const HOMES: readonly SiteHome[] = ['docs', 'site'];
const MODES: readonly RestrictedMode[] = ['hidden', 'teaser'];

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

    const ingest = pathname.match(/^\/_strata\/c\/registry\/builds\/([^/]+)\/ingest$/);
    if (ingest) return await buildsIngestRoute(request, env, auth, ingest[1]);

    return jsonNotFound();
  } catch (error) {
    if (!(error instanceof RegistryError)) throw error;
    if (error.status === 404) return jsonNotFound();
    return jsonResponse({ error: error.message }, error.status);
  }
}
