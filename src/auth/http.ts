/** Request-shape helpers shared by the auth routes and middleware. */

export function isSameOrigin(request: Request): boolean {
  const origin = request.headers.get('origin');
  if (!origin) return false;
  try {
    return new URL(origin).origin === new URL(request.url).origin;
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
