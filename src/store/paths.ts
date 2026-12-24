/**
 * K2: paths are canonicalised by rewriting alone, before any lookup, so
 * `/docs//a/`, `/docs/./a` and `/docs/a` all resolve to the same row and the
 * same 404. A path that cannot be canonicalised yields `''`, which matches
 * nothing.
 */
export function canonicalPath(raw: string): string {
  const segments = raw.split('/').filter((segment) => segment !== '' && segment !== '.');
  if (segments.includes('..') || segments.some((segment) => /[\u0000-\u001f\u007f\\]/.test(segment))) return '';
  return '/' + segments.join('/');
}

/**
 * F1/R4: a stored path may not end in `.md` — the twin route `/docs/[...slug].md`
 * claims `/docs/<path>.md` as the twin of `<path>`, so a page stored at `/a.md`
 * would have no reachable HTML and its twin would serve `/a`. Refused at every
 * write: save, import and git sync.
 */
export const reservedPath = (path: string): boolean => path.endsWith('.md');
