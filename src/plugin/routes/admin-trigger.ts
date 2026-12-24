import type { APIRoute } from 'astro';

import { triggerProject, TriggerError } from '../../sync/tick';
import { ControlPlaneError } from '../../store/control-plane';
import { operatorAuthorised, operatorReader } from '../../store/import';
import { jsonNotFound, jsonResponse } from '../http';

/**
 * `POST /_strata/admin/trigger` (§6.4, §6.1): the manual trigger — `{ project }`, a slug. The
 * registry writes the `builds` row (`trigger = 'manual'`, one queued build per project and
 * kind: while one is in flight a second request is the 409 carrying that row and re-ingests
 * nothing), the site writes its `project_trigger` and `build_queued` rows (K12), the project's
 * pull sources ingest from their current head with the credential the registry releases, and the
 * site reports how the ingest ended (`build_finished`: `active`, or `failed`) so the row never
 * stays queued and the next trigger runs again (`src/sync/tick.ts`).
 *
 * The caller is the control plane (L1: it is the only caller of a site's admin routes), under
 * the site's operator token: a Bearer `OPERATOR_TOKEN` compared in constant time, and the one
 * 404 — not a 401 — when it is unset or wrong (K15). Bearer-only, so no Origin check: a cookie
 * session can never authorise anything here (K8). The dashboard's own trigger route (R5) is
 * the panel's; this is the site's.
 */
export const POST: APIRoute = async ({ request, rewrite }) => {
  if (!(await operatorAuthorised(request))) return rewrite('/404');

  let body: { project?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return jsonResponse({ error: 'expected a JSON body' }, 400);
  }
  if (typeof body !== 'object' || body === null || typeof body.project !== 'string' || body.project.trim() === '') {
    return jsonResponse({ error: 'project (the slug) is required' }, 400);
  }

  try {
    const { project, ...result } = await triggerProject(operatorReader(), body.project.trim());
    // The projection row is not the caller's to read (it may carry a legacy token hash); the slug is.
    return jsonResponse({ ...result, project: project.slug }, 201);
  } catch (error) {
    if (error instanceof TriggerError) {
      if (error.status === 404) return jsonNotFound('POST');
      // §6.4: a build in flight is the 409, and its body returns the existing row.
      return jsonResponse({ error: error.message, ...(error.build ? { build: error.build } : {}) }, error.status);
    }
    // The registry refused or could not be reached — queueing or recording the end; its status is not the caller's answer.
    if (error instanceof ControlPlaneError) return jsonResponse({ error: 'the control plane could not record the build' }, 502);
    throw error;
  }
};
