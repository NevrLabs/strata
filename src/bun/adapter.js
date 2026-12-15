// @ts-check
import { fileURLToPath } from 'node:url';

/**
 * Spike #46b-2: Astro adapter for the Bun server (research #51, adapter design
 * items 1–2 and 7). `entrypointResolution: 'auto'` makes `src/bun/entry.ts`
 * the SSR build input, emitted as `dist/server/entry.mjs`; the client build
 * stays `dist/client`.
 *
 * The Vite plugin resolves `cloudflare:workers` in Strata's server graph to
 * `src/bun/bindings.ts` and leaves `bun:sqlite` to Bun. Paths are resolved
 * from the Astro root: this spike builds the repository's own site, whose
 * root is the package tree.
 */
export default function bunAdapter() {
  /** @type {string} */
  let entry = '';
  return {
    name: 'strata-bun',
    hooks: {
      /** @param {{ config: import('astro').AstroConfig, updateConfig: (c: any) => void }} options */
      'astro:config:setup': ({ config, updateConfig }) => {
        const bindings = fileURLToPath(new URL('./src/bun/bindings.ts', config.root));
        entry = fileURLToPath(new URL('./src/bun/entry.ts', config.root));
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
