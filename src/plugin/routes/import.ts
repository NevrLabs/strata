import type { APIRoute } from 'astro';

import { jsonResponse } from '../http';
import {
  importPages,
  ImportError,
  operatorAuthorised,
  operatorReader,
  type ImportEntry,
} from '../../store/import';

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
    const revisions = await importPages(operatorReader(), entries);
    return jsonResponse({ imported: entries.length, revisions }, 201);
  } catch (error) {
    if (error instanceof ImportError) return jsonResponse({ error: error.message }, 400);
    throw error;
  }
};
