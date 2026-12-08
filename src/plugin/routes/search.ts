import type { APIRoute } from 'astro';

import { jsonResponse } from '../http';
import { searchPages } from '../../store/search';

/** §3 search. The query is bound as a parameter and `%`/`_` are escaped in SQL (K3). */
export const GET: APIRoute = async ({ locals, url, request }) => {
  const query = (url.searchParams.get('q') ?? '').trim().slice(0, 200);
  const hits = query ? await searchPages(locals.reader, query) : [];
  return jsonResponse(hits, 200, request.method);
};
