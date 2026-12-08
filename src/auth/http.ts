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

/** `next` must be a same-origin absolute path; anything else falls back to `/`. */
export function safeNext(value: string | null): string {
  if (!value || !value.startsWith('/') || value.startsWith('//')) return '/';
  if (value.includes('\\') || value.includes('\n') || value.includes('\r')) return '/';
  return value;
}
