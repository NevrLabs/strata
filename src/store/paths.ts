/**
 * K2: paths are canonicalised by rewriting alone, before any lookup, so
 * `/docs//a/`, `/docs/./a` and `/docs/a` all resolve to the same row and the
 * same 404. A path that cannot be canonicalised yields `''`, which matches
 * nothing. C1: the one implementation lives in `src/sync/content.ts` so the
 * compiler path imports no store; this module keeps every existing importer.
 */
export { canonicalPath } from '../sync/content';
