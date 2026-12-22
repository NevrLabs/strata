/**
 * R2 — the control plane's HTTP helpers (design v0.8 §3.1, §8; D7). The site's
 * `src/plugin/http.ts` pulls in the site store and the virtual ladder module,
 * so the two shapes are copied here: `{ error: 'not found' }` at 404 is the one
 * 404, byte-identical for hidden and missing (K2).
 */
import { CSP } from '../csp';

export function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

/** K2: hidden and missing API objects are byte-identical. */
export const jsonNotFound = (): Response => jsonResponse({ error: 'not found' }, 404);

export const jsonUnauthorized = (): Response => jsonResponse({ error: 'unauthorized' }, 401);

export function textResponse(body: string, status: number, headers: Record<string, string> = {}): Response {
  return new Response(body, { status, headers });
}

export function methodNotAllowed(allow: string): Response {
  return new Response('Method not allowed', { status: 405, headers: { allow } });
}

/**
 * One spelling per object id: anything but a plain positive integer is a miss
 — including one `Number` cannot represent exactly (2^53 + 1 would round to
 another object's id).
 */
export function parseId(value: string): number | null {
  if (!/^[1-9]\d{0,15}$/.test(value)) return null;
  const id = Number(value);
  return Number.isSafeInteger(id) ? id : null;
}

/**
 * §8 (src/plugin/middleware.ts:26-36): the four headers, set once in the
 * handler's exit path. `same-origin`, not `no-referrer`: a browser sends
 * `Origin: null` under `no-referrer` on same-site form POSTs (K8).
 */
export function withSecurityHeaders(response: Response): Response {
  if (!response.headers.has('cache-control')) response.headers.set('cache-control', 'private, no-store');
  if (!response.headers.has('referrer-policy')) response.headers.set('referrer-policy', 'same-origin');
  if (!response.headers.has('x-content-type-options')) response.headers.set('x-content-type-options', 'nosniff');
  if (!response.headers.has('content-security-policy')) response.headers.set('content-security-policy', CSP);
  return response;
}
