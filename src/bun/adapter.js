// @ts-check
import { fileURLToPath } from 'node:url';

/**
 * The Astro adapter for Strata's Bun server (design v0.8 §2.1, §11 B2).
 * `entrypointResolution: 'auto'` makes `src/bun/entry.ts` the SSR build input,
 * emitted as `dist/server/entry.mjs`; the client build stays `dist/client`.
 *
 * The Vite plugin resolves `cloudflare:workers` in Strata's server graph to
 * `src/bun/bindings.ts` and leaves `bun:sqlite` to Bun. Both are resolved from
 * this module's own location, so an installed package resolves its own files
 * rather than the site's root.
 */
export default function bunAdapter() {
  /** @type {string} */
  let entry = '';
  return {
    name: 'strata-bun',
    hooks: {
      /** @param {{ updateConfig: (c: any) => void }} options */
      'astro:config:setup': ({ updateConfig }) => {
        const bindings = fileURLToPath(new URL('./bindings.ts', import.meta.url));
        entry = fileURLToPath(new URL('./entry.ts', import.meta.url));
        updateConfig({
          vite: {
            plugins: [
              {
                name: 'strata-bun:resolve',
                enforce: 'pre',
                /** @param {string} id */
                resolveId(id) {
                  if (id === 'cloudflare:workers') return bindings;
                  if (id === 'bun:sqlite') return { id, external: true };
                  return null;
                },
              },
            ],
            // A packed consumer's Strata modules live in node_modules and
            // would otherwise be externalised, leaving `cloudflare:workers`
            // unresolved at runtime.
            ssr: { noExternal: ['@nevrlabs/strata'] },
          },
        });
      },
      /** @param {{ setAdapter: (adapter: any) => void }} options */
      'astro:config:done': ({ setAdapter }) => {
        setAdapter({
          name: 'strata-bun',
          entrypointResolution: 'auto',
          serverEntrypoint: entry,
          adapterFeatures: { buildOutput: 'server' },
          // Astro's config check reads the default image service as sharp even
          // when no page uses images; the build never loads it.
          supportedAstroFeatures: { serverOutput: 'stable', sharpImageService: 'stable' },
        });
      },
    },
  };
}
