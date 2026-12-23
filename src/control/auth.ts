/**
 * R2 — who may call the control plane (design v0.8 §3.1 555-563, §5 766-769,
 * L2, L5, L12; K7, K15; D5, D7, D8).
 *
 * The registry API and `/_strata/mcp` are bearer-only: no cookie is read, and
 * a cookie beside a valid bearer is refused. Each route takes one kind: the
 * CLI's bearer (audience `strata-cli`) or a site's own operator token (looked
 * up by its SHA-256; an unknown or wrong one is the one 404, nothing written).
 * An IdP agent token is neither here yet (C3) — a token that verifies as
 * neither kind is 401.
 */
import { resolveReader } from '../auth';
import { verifyCliBearer } from '../auth/cli-bearer';
import { sha256Hex } from '../auth/cookies';
import { getOperator } from '../store/registry/operators';
import { findSiteByTokenHash } from '../store/registry/sites';
import { RegistryError, systemActor, type Operator, type RegistryPerm } from '../store/registry/types';

import type { ControlEnv } from './env';

/** D8: the control plane's own scope rule; `src/auth/index.ts`'s `bearerScope` stays the site's. */
export const registryApi = (pathname: string): boolean =>
  pathname.startsWith('/_strata/c/registry/') || pathname === '/_strata/mcp';

const REGISTRY_PERMS: readonly RegistryPerm[] = ['site:create', 'site:admin', 'build:run'];

export function isRegistryPerm(value: string): value is RegistryPerm {
  return (REGISTRY_PERMS as readonly string[]).includes(value);
}

/** K15: a constant-time string compare — the length difference is folded in, never short-circuited. */
export function constantTimeEqual(left: string, right: string): boolean {
  const a = new TextEncoder().encode(left);
  const b = new TextEncoder().encode(right);
  let diff = a.length ^ b.length;
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    diff |= (a[index] ?? 0) ^ (b[index] ?? 0);
  }
  return diff === 0;
}

/**
 * D5: effective perms = the session's claim perms ∩ the operator row's — a
 * role without a row is not an operator, a row without the role grants
 * nothing (fail closed).
 */
export async function operatorFor(sub: string, claimPerms: readonly string[]): Promise<Operator | null> {
  const row = await getOperator(systemActor, sub);
  if (!row) return null;
  return { sub, perms: row.perms.filter((perm) => claimPerms.includes(perm)) };
}

/** The signed-in operator from the session cookie: the control plane never calls `resolveReader` for a registry route. */
export async function operatorFromCookie(request: Request, env: ControlEnv): Promise<Operator | null> {
  const reader = await resolveReader(request, env);
  if (reader.kind !== 'user' || !reader.sub) return null;
  return operatorFor(reader.sub, reader.perms);
}

export type RegistryAuth =
  | { kind: 'cli'; operator: Operator }
  | { kind: 'site'; siteId: number; operator: Operator };

/**
 * K7/K15: the registry API's one authenticator. `null` is the 401; an unknown
 * or wrong site token throws `RegistryError(404)` — the one 404, nothing
 * written.
 */
export async function authenticateRegistryRequest(
  request: Request,
  env: ControlEnv,
): Promise<RegistryAuth | null> {
  // K7: a cookie is never read here — alone, or beside a valid bearer, it is 401.
  if (request.headers.has('cookie')) return null;
  const header = request.headers.get('authorization');
  if (!header) return null;
  const match = header.trim().match(/^Bearer\s+(\S+)$/i);
  if (!match) return null;
  const token = match[1];

  try {
    const identity = await verifyCliBearer(request, env);
    return { kind: 'cli', operator: { sub: identity.sub, perms: identity.perms.filter(isRegistryPerm) } };
  } catch {
    // Not a CLI bearer: the next kind is the site's operator token.
  }
  // A JWT that is not a CLI bearer is another kind of token (an IdP agent
  // token, C3's) — 401. A site's token is 32 random bytes, never a JWT (L2).
  if (token.split('.').length === 3) return null;

  const hash = await sha256Hex(token);
  const site = await findSiteByTokenHash(systemActor, hash);
  if (!site || !constantTimeEqual(site.operator_token_sha256, hash)) {
    throw new RegistryError(404, 'not found');
  }
  return { kind: 'site', siteId: site.id, operator: { sub: `site:${site.id}`, perms: [] } };
}
