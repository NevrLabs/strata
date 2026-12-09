/**
 * Routes the Strata plugin injects. They live here, not in `src/pages/`:
 * Astro ignores `_`-prefixed directories there, so `src/pages/_strata/…` would
 * never route.
 */

const route = (file: string): string => new URL(file, import.meta.url).pathname;

export const authRoutes: { pattern: string; entrypoint: string }[] = [
  { pattern: '/_strata/login', entrypoint: route('./login.ts') },
  { pattern: '/_strata/callback', entrypoint: route('./callback.ts') },
  { pattern: '/_strata/logout', entrypoint: route('./logout.ts') },
];
