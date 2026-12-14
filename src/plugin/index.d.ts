/**
 * Strata: pages from D1, rendered through Starlight's layout.
 *
 * The page route lives under /docs/ because Starlight always injects its own
 * `[...slug]` and an identical pattern would lose the tie. See docs/decisions/0001-routing.md.
 *
 * @param {StrataOptions} [options]
 * @returns {import('@astrojs/starlight/types').StarlightPlugin}
 */
export function strata(options?: StrataOptions): import("@astrojs/starlight/types").StarlightPlugin;
export type StrataOptions = {
    /**
     * Ordered classification labels; the first is public. 1–9 entries.
     */
    levels?: string[] | undefined;
    /**
     * What answers `/` (§6): `'docs'` injects the plugin's redirect to `/docs/`; `'site'` leaves it to the site's `src/pages/index.astro`. Default `'docs'`.
     */
    home?: "docs" | "site" | undefined;
};
export const STRATA_PROBE: 1;
