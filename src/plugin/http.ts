import { TOP_LEVEL } from '../levels';
import { auditRead } from '../store/audit';
import type { Page } from '../store/types';

/** The JSON surface's one response shape: `/404` stays the only HTML 404 (K2). */
export const jsonResponse = (data: unknown, status = 200, method = 'GET'): Response =>
  new Response(method === 'HEAD' ? null : JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json' },
  });

/** K2: hidden and missing API objects are byte-identical. */
export const jsonNotFound = (method = 'GET'): Response => jsonResponse({ error: 'not found' }, 404, method);

/** One spelling per object id: anything but a plain positive integer is a miss (K2). */
export const parseId = (value: string | undefined): number | null =>
  value !== undefined && /^[1-9]\d{0,15}$/.test(value) ? Number(value) : null;

/**
 * K12: every route that returns a top-level body audits it here, after the
 * response (`waitUntil`). Without `waitUntil` (a bare `astro dev`, a test) the
 * row is written inline rather than dropped. `HEAD` returns no body: not a read.
 */
export async function auditTopRead(
  locals: App.Locals,
  method: string,
  target: Pick<Page, 'id' | 'revision_id' | 'level'> & { project_id?: number | null },
  via?: 'search',
): Promise<void> {
  if (method === 'HEAD') return;
  const read = auditRead(locals.reader, target, TOP_LEVEL, via);
  if (read && locals.cfContext) locals.cfContext.waitUntil(read);
  else if (read) await read;
}
