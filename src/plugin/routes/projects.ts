/**
 * `POST /_strata/admin/projects` (K15, L2/L3, A3): the control plane's
 * projection of the site's projects. The operator bearer is K15's — unset or
 * wrong is the one 404, the same bytes as any other route. No Origin check:
 * bearer-only, so a cookie session can never authorise anything here (K8).
 */
import type { APIRoute } from 'astro';

import { operatorAuthorised, operatorReader } from '../../store/import';
import { applyProjects, ProjectError } from '../../store/projects';
import { jsonResponse } from '../http';

/** R1 fix 6: the projection body is capped (about 100 rows; a byte cap too). */
const MAX_ROWS = 100;
const MAX_BYTES = 64 * 1024;

export const POST: APIRoute = async ({ request, rewrite }) => {
  if (!(await operatorAuthorised(request))) return rewrite('/404');

  let raw: string;
  try {
    raw = await request.text();
  } catch {
    return jsonResponse({ error: 'expected a JSON body' }, 400);
  }
  if (new TextEncoder().encode(raw).length > MAX_BYTES) {
    return jsonResponse({ error: `projection body is over ${MAX_BYTES} bytes` }, 400);
  }
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return jsonResponse({ error: 'expected a JSON body' }, 400);
  }
  const rows = Array.isArray(body)
    ? body
    : typeof body === 'object' && body !== null && Array.isArray((body as { projects?: unknown }).projects)
      ? ((body as { projects: unknown[] }).projects)
      : null;
  if (rows === null || rows === undefined) return jsonResponse({ error: 'expected an array of project rows' }, 400);
  if (rows.length > MAX_ROWS) return jsonResponse({ error: `at most ${MAX_ROWS} project rows` }, 400);

  try {
    const projects = await applyProjects(operatorReader(), rows);
    return jsonResponse({ projects });
  } catch (error) {
    if (error instanceof ProjectError) {
      return jsonResponse({ error: error.message, ...error.details }, error.status);
    }
    throw error;
  }
};
