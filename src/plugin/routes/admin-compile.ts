/**
 * `POST /_strata/admin/compile` (design v0.8 §8.2; K15, K18): the site's door
 * for a compiled batch. The operator bearer is K15's — unset or wrong is the
 * one 404, the same bytes as any other route. No Origin check: bearer-only, so
 * a cookie session can never authorise anything here (K8). Every field of the
 * batch is validated in `src/store/compiler-ingest.ts` before one write.
 */
import type { APIRoute } from 'astro';

import { readCappedText } from '../../body-limit';
import { CompileError, compileImport, MAX_COMPILE_BATCH_BYTES } from '../../store/compiler-ingest';
import { operatorAuthorised, operatorReader } from '../../store/import';
import { jsonResponse } from '../http';

export const POST: APIRoute = async ({ request, rewrite }) => {
  if (!(await operatorAuthorised(request))) return rewrite('/404');

  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_COMPILE_BATCH_BYTES) {
    return jsonResponse({ error: 'compile batch over 8 MB' }, 413);
  }
  // M3: stream the body with a running byte count; cancel at the cap.
  const capped = await readCappedText(request, MAX_COMPILE_BATCH_BYTES, 'compile batch over 8 MB');
  if (!('text' in capped)) return jsonResponse({ error: capped.error }, capped.status);
  let body: unknown;
  try {
    body = JSON.parse(capped.text);
  } catch {
    return jsonResponse({ error: 'expected a JSON body' }, 400);
  }

  try {
    const result = await compileImport(operatorReader(), body);
    return jsonResponse(
      { pages: result.pages, revisions: result.revisions, audit_ids: result.auditIds, conflicts: result.conflicts },
      201,
    );
  } catch (error) {
    if (error instanceof CompileError) return jsonResponse({ error: error.message }, error.status);
    throw error;
  }
};
