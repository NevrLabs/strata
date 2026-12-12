// @ts-check
import { authRoutes } from '../auth/routes/index.js';
import { configPlugin } from './config.js';

/**
 * @typedef {object} StrataOptions
 * @property {string[]} [levels] Ordered classification labels; the first is public. 1–9 entries.
 */

/** The default ladder; `src/levels.ts` always reads what the plugin resolved. */
const DEFAULT_LEVELS = ['Public', 'Internal', 'Confidential', 'Restricted'];

const ROUTES = new URL('./routes/', import.meta.url);

/**
 * @param {string} file
 * @returns {string}
 */
const route = (file) => new URL(file, ROUTES).pathname;

/**
 * Strata: pages from D1, rendered through Starlight's layout.
 *
 * The page route lives under /docs/ because Starlight always injects its own
 * `[...slug]` and an identical pattern would lose the tie. See docs/decisions/0001-routing.md.
 *
 * @param {StrataOptions} [options]
 * @returns {import('@astrojs/starlight/types').StarlightPlugin}
 */
export function strata({ levels = DEFAULT_LEVELS } = {}) {
  if (levels.length < 1 || levels.length > 9) {
    throw new Error('strata: `levels` must have 1–9 labels');
  }

  /** @type {import('@astrojs/starlight/types').StarlightPlugin} */
  const plugin = {
    name: 'strata',
    hooks: {
      'config:setup'({ addIntegration, config, logger }) {
        if (config.prerender !== false) {
          logger.warn('Strata needs `prerender: false` in the Starlight config.');
        }
        addIntegration({
          name: 'strata-routes',
          hooks: {
            'astro:config:setup': ({ addMiddleware, injectRoute, updateConfig }) => {
              // §2.3: the request middleware ships in the package, so the plugin
              // registers it; Astro resolves only `<srcDir>/middleware` on its own.
              // `pre` keeps today's order: Starlight's locals, then this.
              // PROBE (reverted by the next commit): the registration is removed
              // here only to record the red run of the two assertions that cover
              // it — test/plugin/config.test.ts and the clean-site job's request.
              // `void` keeps lint quiet so the two assertions are what fail.
              void addMiddleware;
              // addMiddleware({ entrypoint: new URL('./middleware.ts', import.meta.url), order: 'pre' });
              // F13: the one ladder the runtime sees is this list, as a virtual
              // module (`src/levels.ts` re-exports it).
              updateConfig({ vite: { plugins: [configPlugin(levels)] } });
              injectRoute({ pattern: '/docs/[...slug]', entrypoint: route('Page.astro') });
              // One 404 renderer (K2). Starlight's own 404 route is disabled by the install.
              injectRoute({ pattern: '/404', entrypoint: route('NotFound.astro') });
              injectRoute({ pattern: '/_strata/search', entrypoint: route('search.ts') });
              injectRoute({ pattern: '/_strata/files/[id]', entrypoint: route('files.ts') });
              injectRoute({ pattern: '/_strata/api/[...rest]', entrypoint: route('api.ts') });
              injectRoute({ pattern: '/_strata/admin/import', entrypoint: route('import.ts') });
              // P7: push sync — the operator's sources and the push endpoint.
              injectRoute({ pattern: '/_strata/admin/sync-sources/[...id]', entrypoint: route('sync-sources.ts') });
              injectRoute({ pattern: '/_strata/sync/push', entrypoint: route('push.ts') });
              // P3: the editor, its JSON write + preview endpoints, and its
              // browser script. The script is served so `script-src 'self'`
              // covers it and the §8 hash list stays unchanged.
              injectRoute({ pattern: '/_strata/edit/[...path]', entrypoint: route('edit.astro') });
              injectRoute({ pattern: '/_strata/edit/preview', entrypoint: route('edit-preview.ts') });
              injectRoute({ pattern: '/_strata/edit/write/[...path]', entrypoint: route('edit-write.ts') });
              injectRoute({ pattern: '/_strata/edit/client.js', entrypoint: route('edit-client.ts') });
              injectRoute({ pattern: '/_strata/history/[...path]', entrypoint: route('history.astro') });
              injectRoute({ pattern: '/_strata/diff/[...ids]', entrypoint: route('diff.astro') });
              for (const authRoute of authRoutes) injectRoute(authRoute);
            },
          },
        });
      },
    },
  };

  return plugin;
}
