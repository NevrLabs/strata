import type { APIRoute } from 'astro';

import { operatorAuthorised } from '../../store/import';
import { createPushSource, listPushSources, revokePushSource } from '../../store/sync';
import { jsonResponse, jsonNotFound, parseId } from '../http';

/**
 * Push sync sources (P7), under the same operator token as the import route
 * (K15): a Bearer `OPERATOR_TOKEN` compared in constant time, and the one 404 —
 * not a 401 — when it is unset or wrong, so these routes are indistinguishable
 * from missing ones. No Origin check: bearer-only, like every `/_strata/admin`
 * route, so a cookie session can never authorise anything here (K8).
 */

export const POST: APIRoute = async ({ request, rewrite }) => {
  if (!(await operatorAuthorised(request))) return rewrite('/404');

  let body: { name?: unknown; glob?: unknown; path_prefix?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return jsonResponse({ error: 'expected a JSON body' }, 400);
  }
  if (typeof body.name !== 'string' || body.name.trim() === '') return jsonResponse({ error: 'name is required' }, 400);
  if (body.glob !== undefined && typeof body.glob !== 'string') return jsonResponse({ error: 'glob must be a string' }, 400);
  if (body.path_prefix !== undefined && typeof body.path_prefix !== 'string') {
    return jsonResponse({ error: 'path_prefix must be a string' }, 400);
  }

  const created = await createPushSource({ name: body.name, glob: body.glob, path_prefix: body.path_prefix });
  // The token is returned once; only its hash is stored.
  return jsonResponse(created, 201);
};

export const GET: APIRoute = async ({ request, rewrite }) => {
  if (!(await operatorAuthorised(request))) return rewrite('/404');
  return jsonResponse({ sources: await listPushSources() });
};

export const DELETE: APIRoute = async ({ request, rewrite, params }) => {
  if (!(await operatorAuthorised(request))) return rewrite('/404');
  const id = parseId(params.id);
  if (id === null || !(await revokePushSource(id))) return jsonNotFound('DELETE');
  return jsonResponse({ revoked: true }, 200, 'DELETE');
};
