// @ts-check

/**
 * Routes the Strata plugin injects. They live here, not in `src/pages/`:
 * Astro ignores `_`-prefixed directories there, so `src/pages/_strata/…` would
 * never route.
 */

/**
 * @param {string} file
 * @returns {string}
 */
const route = (file) => new URL(file, import.meta.url).pathname;

/** @type {{ pattern: string; entrypoint: string }[]} */
export const authRoutes = [
  { pattern: '/_strata/login', entrypoint: route('./login.ts') },
  { pattern: '/_strata/callback', entrypoint: route('./callback.ts') },
  { pattern: '/_strata/logout', entrypoint: route('./logout.ts') },
];
