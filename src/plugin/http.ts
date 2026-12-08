/** The JSON surface's one response shape: `/404` stays the only HTML 404 (K2). */
export const jsonResponse = (data: unknown, status = 200, method = 'GET'): Response =>
  new Response(method === 'HEAD' ? null : JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json' },
  });

/** K2: hidden and missing API objects are byte-identical. */
export const jsonNotFound = (method = 'GET'): Response => jsonResponse({ error: 'not found' }, 404, method);
