import type { APIRoute } from 'astro';

import { auditTopRead, jsonResponse } from '../http';
import { searchPages } from '../../store/search';

/** §3 search. The query is bound as a parameter and `%`/`_` are escaped in SQL (K3). */
export const GET: APIRoute = async ({ locals, url, request }) => {
  const query = (url.searchParams.get('q') ?? '').trim().slice(0, 200);
  const hits = query ? await searchPages(locals.reader, query) : [];
  // N7: a hit at the top level is a read of that page's body (a 160-character
  // window of it), so it audits through the same path as a page view (K12).
  // A teaser hit carries title and level only, never a body: no read row (R1 fix 3).
  for (const hit of hits) if (!hit.teaser) await auditTopRead(locals, request.method, hit, 'search');
  return jsonResponse(hits, 200, request.method);
};
