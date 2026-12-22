/** Request-shape helpers shared by the auth routes and middleware. */

export function isSameOrigin(request: Request, expectedOrigin?: string): boolean {
  const origin = request.headers.get('origin');
  if (!origin) return false;
  try {
    return new URL(origin).origin === (expectedOrigin ?? new URL(request.url).origin);
  } catch {
    return false;
  }
}

const NEXT_BASE = 'https://strata.invalid';

/**
 * `next` must stay on this origin. Resolve it the way a browser will (the URL
 * parser drops tabs and newlines and treats `\` as `/`), keep it only if the
 * origin is unchanged, and return the normalised path, never the raw input.
 */
export function safeNext(value: string | null): string {
  if (!value || !value.startsWith('/')) return '/';
  try {
    const url = new URL(value, NEXT_BASE);
    if (url.origin !== NEXT_BASE) return '/';
    const path = `${url.pathname}${url.search}${url.hash}`;
    return path.startsWith('//') ? '/' : path;
  } catch {
    return '/';
  }
}

/**
 * Where sign-in returns the reader: the `next` param when it is a same-origin
 * path, else the same-origin Referer, else `/`. The sign-in link on a 404 page
 * (a hidden or missing page, rewritten to `/404`) carries no `next`, so the
 * requested path is never reflected into the 404 body and hidden and missing
 * stay byte-identical (K2); the Referer is that requested page (R-P5A m2).
 */
export function nextTarget(request: Request): string {
  const url = new URL(request.url);
  const explicit = safeNext(url.searchParams.get('next'));
  if (explicit !== '/') return explicit;
  const referer = request.headers.get('referer');
  if (!referer) return '/';
  try {
    const from = new URL(referer);
    return from.origin === url.origin ? safeNext(`${from.pathname}${from.search}${from.hash}`) : '/';
  } catch {
    return '/';
  }
}
