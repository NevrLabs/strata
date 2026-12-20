// @ts-check
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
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
 *
 * B3/F2: the build's own account. `astro:build:ssr` carries the client assets
 * (including SSR-emitted assets that Astro later moves to `dist/client`) and
 * the Vite SSR plugin records every emitted bundle filename, so one narrow
 * sidecar `<outDir>/../.strata-build/account.json` lists what the build wrote
 * as paths relative to `dist/`. `verify()` refuses anything else.
 */
export default function bunAdapter() {
  /** @type {string} */
  let entry = '';
  /** @type {URL | null} */
  let outDir = null;
  /** @type {string} */
  let base = '/';
  /** @type {Map<string, 'asset' | 'chunk'>} */
  const ssrFiles = new Map();
  /** @type {string[]} */
  let manifestAssets = [];

  /**
   * @param {string} raw
   * @returns {string}
   */
  const relativeAsset = (raw) => {
    let path = String(raw).split(/[?#]/)[0] ?? String(raw);
    try {
      path = decodeURIComponent(path);
    } catch {
      // Keep the raw spelling for the file-name comparison.
    }
    if (path.startsWith(base)) path = path.slice(base.length);
    return path.replace(/^\/+/, '');
  };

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
              {
                name: 'strata-bun:account',
                /** @param {{ name: string }} environment */
                applyToEnvironment(environment) {
                  return environment.name === 'ssr';
                },
                /** @param {unknown} _options @param {Record<string, { type?: string }>} bundle */
                generateBundle(_options, bundle) {
                  for (const [fileName, output] of Object.entries(bundle)) {
                    if (fileName.startsWith('.vite/')) continue;
                    if (output && typeof output === 'object') {
                      ssrFiles.set(fileName, output.type === 'asset' ? 'asset' : 'chunk');
                    }
                  }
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
      /** @param {{ config: { outDir: URL | string; base: string }; setAdapter: (adapter: any) => void }} options */
      'astro:config:done': ({ config, setAdapter }) => {
        outDir = config.outDir instanceof URL ? config.outDir : new URL(String(config.outDir));
        base = typeof config.base === 'string' ? config.base : '/';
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
      /** @param {{ manifest: { assets?: unknown } }} options */
      'astro:build:ssr': ({ manifest }) => {
        manifestAssets = Array.isArray(manifest?.assets)
          ? manifest.assets.filter((asset) => typeof asset === 'string')
          : [];
      },
      /** @param {{ dir: URL }} options */
      'astro:build:done': ({ dir }) => {
        if (outDir === null) return;
        const outHref = outDir.href.endsWith('/') ? outDir.href : `${outDir.href}/`;
        const accountUrl = new URL('../.strata-build/account.json', outHref);
        const existsAt = (/** @type {string} */ rel) => existsSync(fileURLToPath(new URL(rel, outHref)));
        const account = new Set();
        // The client assets the build listed for `client/` — only where the
        // build actually wrote the file.
        for (const asset of manifestAssets) {
          const rel = `client/${relativeAsset(asset)}`;
          if (existsAt(rel)) account.add(rel);
        }
        for (const [fileName, kind] of ssrFiles) {
          // Chunks stay as they are; for an asset, record only the side(s) where
          // the build wrote it. Astro 7.5 leaves some SSR assets in `server/`
          // while listing them as client assets.
          if (kind !== 'asset') {
            account.add(`server/${fileName}`);
            continue;
          }
          for (const side of ['server', 'client']) {
            if (existsAt(`${side}/${fileName}`)) account.add(`${side}/${fileName}`);
          }
        }
        void dir;
        const sorted = [...account].sort();
        const accountPath = fileURLToPath(accountUrl);
        mkdirSync(dirname(accountPath), { recursive: true, mode: 0o755 });
        writeFileSync(accountPath, `${JSON.stringify(sorted, null, 2)}\n`, { encoding: 'utf8', mode: 0o644 });
      },
    },
  };
}
