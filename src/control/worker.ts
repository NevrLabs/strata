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

import { callback, cliToken, login, logout, operatorSubs } from './auth-routes';
import { registryApi } from './auth';
import type { ControlEnv } from './env';
import { jsonNotFound, jsonUnauthorized, withSecurityHeaders } from './http';
import { registryRoute } from './registry-routes';

export { operatorSubs };

const AUTH_ROUTES: Record<string, (request: Request, env: ControlEnv) => Promise<Response>> = {
  '/_strata/c/login': login,
  '/_strata/c/callback': callback,
  '/_strata/c/logout': logout,
  '/_strata/c/cli/token': cliToken,
};

async function route(request: Request, env: ControlEnv, pathname: string): Promise<Response> {
  if (pathname === '/_strata/mcp') return jsonUnauthorized();
  if (!pathname.startsWith('/_strata/c/')) return jsonNotFound();

  const handler = AUTH_ROUTES[pathname];
  if (handler) {
    if (pathname === '/_strata/c/login' || pathname === '/_strata/c/callback') {
      const subs = operatorSubs(env.STRATA_OPERATORS);
      if (subs.length > 0) await seedOperators(systemActor, subs);
    }
    return handler(request, env);
  }
  if (registryApi(pathname)) return registryRoute(request, env, pathname);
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
