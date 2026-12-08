import type { APIRoute } from 'astro';
import { TOP_LEVEL } from '../../levels';

import { jsonResponse } from '../http';
import { importPages, ImportError, operatorAuthorised, type ImportEntry } from '../../store/import';
import type { Reader } from '../../store/types';

/** §6: operator calls run as a system reader at the top level. */
const operator = (): Reader => ({
  kind: 'system',
  sub: 'operator',
  clearance: TOP_LEVEL,
  perms: ['page:write', 'page:classify', 'space:manage'],
});

/**
 * `POST /_strata/admin/import` (K15): a Bearer `OPERATOR_TOKEN` compared in
 * constant time, and a 404 — not a 401 — when it is unset or wrong, so the route
 * is indistinguishable from a missing one. Every call that writes is audited.
 */
export const POST: APIRoute = async ({ request, rewrite }) => {
  if (!(await operatorAuthorised(request))) return rewrite('/404');

  let entries: ImportEntry[];
  try {
    entries = (await request.json()) as ImportEntry[];
  } catch {
    return jsonResponse({ error: 'expected a JSON array of pages' }, 400);
  }
  if (!Array.isArray(entries)) return jsonResponse({ error: 'expected a JSON array of pages' }, 400);

  try {
    const revisions = await importPages(operator(), entries);
    return jsonResponse({ imported: entries.length, revisions }, 201);
  } catch (error) {
    if (error instanceof ImportError) return jsonResponse({ error: error.message }, 400);
    throw error;
  }
};
