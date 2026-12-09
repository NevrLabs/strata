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
