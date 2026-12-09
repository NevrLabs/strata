import type { APIRoute } from 'astro';

import { operatorAuthorised, operatorReader } from '../../store/import';
import { createPushSource, listPushSources, PushSourceConflict, revokePushSource } from '../../store/sync';
import { normalizePrefix } from '../../sync/reconcile';
import { jsonResponse, jsonNotFound, parseId } from '../http';

/**
 * Push sync sources (P7), under the same operator token as the import route
 * (K15): a Bearer `OPERATOR_TOKEN` compared in constant time, and the one 404 —
 * not a 401 — when it is unset or wrong, so these routes are indistinguishable
 * from missing ones. No Origin check: bearer-only, like every `/_strata/admin`
 * route, so a cookie session can never authorise anything here (K8). Creating,
 * rotating and revoking a source are each audited (K12).
 */

/** A name is a label, read in lists and audit rows (R-P7 m2). */
const MAX_NAME = 100;

export const POST: APIRoute = async ({ request, rewrite }) => {
  if (!(await operatorAuthorised(request))) return rewrite('/404');

  let body: { name?: unknown; glob?: unknown; path_prefix?: unknown; allow_empty?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return jsonResponse({ error: 'expected a JSON body' }, 400);
  }
  if (typeof body !== 'object' || body === null) return jsonResponse({ error: 'expected a JSON object' }, 400);
  if (typeof body.name !== 'string' || body.name.trim() === '') return jsonResponse({ error: 'name is required' }, 400);
  if (body.name.trim().length > MAX_NAME) return jsonResponse({ error: `name is at most ${MAX_NAME} characters` }, 400);
  if (body.glob !== undefined && typeof body.glob !== 'string') return jsonResponse({ error: 'glob must be a string' }, 400);
  if (body.path_prefix !== undefined && typeof body.path_prefix !== 'string') {
    return jsonResponse({ error: 'path_prefix must be a string' }, 400);
  }
  if (body.allow_empty !== undefined && typeof body.allow_empty !== 'boolean') {
    return jsonResponse({ error: 'allow_empty must be a boolean' }, 400);
  }

  try {
    // Stored as the reads use it: `docs` and `docs/` are one prefix, so they are
    // one source, not two live ones over the same pages (R2-P7 N1).
    const created = await createPushSource(operatorReader(), {
      name: body.name.trim(),
      glob: body.glob,
      path_prefix: normalizePrefix(body.path_prefix ?? ''),
      allow_empty: body.allow_empty,
    });
    // The token is returned once; only its hash is stored. A source created
    // again after its revocation keeps its id, so its pages stay owned (R-P7 M3).
    return jsonResponse(created, created.rotated ? 200 : 201);
  } catch (error) {
    if (error instanceof PushSourceConflict) {
      return jsonResponse({ error: 'a live source with this name and path_prefix exists; revoke it first' }, 409);
    }
    throw error;
  }
};

export const GET: APIRoute = async ({ request, rewrite }) => {
  if (!(await operatorAuthorised(request))) return rewrite('/404');
  return jsonResponse({ sources: await listPushSources() });
};

export const DELETE: APIRoute = async ({ request, rewrite, params }) => {
  if (!(await operatorAuthorised(request))) return rewrite('/404');
  const id = parseId(params.id);
  if (id === null || !(await revokePushSource(operatorReader(), id))) return jsonNotFound('DELETE');
  return jsonResponse({ revoked: true }, 200, 'DELETE');
};
