/**
 * `POST /_strata/admin/compile` (design v0.8 §8.2; K15, K18): the site's door
 * for a compiled batch. The operator bearer is K15's — unset or wrong is the
 * one 404, the same bytes as any other route. No Origin check: bearer-only, so
 * a cookie session can never authorise anything here (K8). Every field of the
 * batch is validated in `src/store/compiler-ingest.ts` before one write.
 */
import type { APIRoute } from 'astro';

import {
  CompileError,
  compileImport,
  MAX_COMPILE_BATCH_BYTES,
} from '../../store/compiler-ingest';
import { operatorReader } from '../../store/import';
import { jsonResponse } from '../http';

export const POST: APIRoute = async ({ request, rewrite }) => {
  // PROBE 2: the operator token check is removed on purpose (K15 red).
  void rewrite;

  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_COMPILE_BATCH_BYTES) {
    return jsonResponse({ error: 'compile batch over 8 MB' }, 413);
  }
  let raw: string;
  try {
    raw = await request.text();
  } catch {
    return jsonResponse({ error: 'expected a JSON body' }, 400);
  }
  if (new TextEncoder().encode(raw).length > MAX_COMPILE_BATCH_BYTES) {
    return jsonResponse({ error: 'compile batch over 8 MB' }, 413);
  }
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return jsonResponse({ error: 'expected a JSON body' }, 400);
  }

  try {
    const result = await compileImport(operatorReader(), body);
    return jsonResponse(
      { pages: result.pages, revisions: result.revisions, audit_ids: result.auditIds },
      201,
    );
  } catch (error) {
    if (error instanceof CompileError) return jsonResponse({ error: error.message }, error.status);
    throw error;
  }
};
