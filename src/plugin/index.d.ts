import type { StarlightPlugin } from '@astrojs/starlight/types';

/**
 * The options an install passes to `strata()`. Written from `src/plugin/index.js`,
 * which is JavaScript: a strict TypeScript consumer resolves this declaration
 * through the `types` condition of the package's `.` export (§2.8), never the
 * JSDoc in the implementation. `scripts/guards.mjs` fails when the two disagree.
 */
export interface StrataOptions {
  /** Ordered classification labels; the first is public. 1–9 entries. */
  levels?: string[];
  /** What answers `/` (§6): `'docs'` (default) injects the plugin's redirect to `/docs/`; `'site'` leaves it to the site's `src/pages/index.astro`. */
  home?: 'docs' | 'site';
}

/**
 * Strata: pages from D1, rendered through Starlight's layout.
 *
 * The page route lives under /docs/ because Starlight always injects its own
 * `[...slug]` and an identical pattern would lose the tie. See docs/decisions/0001-routing.md.
 */
export function strata(options?: StrataOptions): StarlightPlugin;
