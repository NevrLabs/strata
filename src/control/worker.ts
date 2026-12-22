/**
 * R2 — the control plane's Worker entry (design v0.8 §3.1 543-563, §11 R2;
 * D1, D7). A plain Worker: `fetch(request, env)`.
 *
 * Routes: `/_strata/c/login|callback|logout|cli/token` (the operator BFF and
 * the CLI's exchange), `/_strata/c/registry/*` (the service API, bearer only)
 * and `/_strata/mcp` (401 for every method until C3). Everything else is the
 * one 404. Every answer carries the §8 header set, set once here.
 */
import { seedOperators } from '../store/registry/operators';
import { systemActor } from '../store/registry/types';

import { callback, cliToken, login, logout } from './auth-routes';
import type { ControlEnv } from './env';
import { jsonNotFound, jsonUnauthorized, withSecurityHeaders } from './http';
import { registryRoute } from './registry-routes';

const AUTH_ROUTES: Record<string, (request: Request, env: ControlEnv) => Promise<Response>> = {
  '/_strata/c/login': login,
  '/_strata/c/callback': callback,
  '/_strata/c/logout': logout,
  '/_strata/c/cli/token': cliToken,
};

/** D6: `STRATA_OPERATORS` is a comma-separated list of subs; unset → nothing is seeded. */
export function operatorSubs(configured: string | undefined): string[] {
  return (configured ?? '')
    .split(',')
    .map((sub) => sub.trim())
    .filter((sub) => sub !== '');
}

/**
 * D6: the Worker seeds once per isolate, lazily, on the first sign-in request
 * that looks an operator up (`/login`, `/callback`) — never before a registry
 * request is authenticated: a refused call writes nothing (K15). A failed
 * seed clears the promise so a later request can try again.
 */
let seeded: Promise<unknown> | null = null;
function ensureOperators(env: ControlEnv): Promise<unknown> {
  if (!seeded) {
    const subs = operatorSubs(env.STRATA_OPERATORS);
    seeded =
      subs.length === 0
        ? Promise.resolve()
        : seedOperators(systemActor, subs).catch((error: unknown) => {
            seeded = null;
            throw error;
          });
  }
  return seeded;
}

async function route(request: Request, env: ControlEnv, pathname: string): Promise<Response> {
  if (pathname === '/_strata/mcp') return jsonUnauthorized();
  if (!pathname.startsWith('/_strata/c/')) return jsonNotFound();

  const handler = AUTH_ROUTES[pathname];
  if (handler) {
    // The sign-in paths look operators up; the registry API and `/cli/token`
    // never do, so a refused registry call writes nothing (K15).
    if (pathname === '/_strata/c/login' || pathname === '/_strata/c/callback') {
      await ensureOperators(env);
    }
    return handler(request, env);
  }
  if (pathname === '/_strata/c/registry/sites' || pathname.startsWith('/_strata/c/registry/')) {
    return registryRoute(request, env, pathname);
  }
  return jsonNotFound();
}

export default {
  async fetch(request: Request, env: ControlEnv): Promise<Response> {
    const { pathname } = new URL(request.url);
    try {
      return withSecurityHeaders(await route(request, env, pathname));
    } catch (error) {
      console.error(`strata-control: ${request.method} ${pathname} failed`, error);
      return withSecurityHeaders(new Response('Internal Server Error', { status: 500 }));
    }
  },
};
