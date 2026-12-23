// @ts-check
import { fileURLToPath } from 'node:url';

import { authRoutes } from '../auth/routes/index.js';
import { configPlugin } from './config.js';
import { homeProblem } from './home.js';

/**
 * @typedef {object} StrataOptions
 * @property {string[]} [levels] Ordered classification labels; the first is public. 1–9 entries.
 * @property {('docs'|'site')} [home] What answers `/` (§6): `'docs'` injects the plugin's redirect to `/docs/`; `'site'` leaves it to the site's `src/pages/index.astro`. Default `'docs'`.
 */

/** The default ladder; `src/levels.ts` always reads what the plugin resolved. */
const DEFAULT_LEVELS = ['Public', 'Internal', 'Confidential', 'Restricted'];

const ROUTES = new URL('./routes/', import.meta.url);

/** The Handbook theme, shipped with the package (§3): an absolute module path Starlight's `customCss` accepts. */
const THEME = fileURLToPath(new URL('./styles/theme.css', import.meta.url));

/** §6: the install's `/` under `home: 'docs'`, an absolute path the guard compares by identity. */
const HOME_ENDPOINT = fileURLToPath(new URL('home.ts', ROUTES));

/**
 * @param {string} file
 * @returns {string}
 */
const route = (file) => new URL(file, ROUTES).pathname;

/**
 * §6 check 1: a configured redirect at `/` shadows the project's root page. Astro
 * keeps the redirect and drops the file route it shadows, so the resolved-routes
 * hook would see a redirect at `/` and could not say why it is there. Refusing
 * the declaration in setup names it; the hook still checks what Astro resolved.
 *
 * @param {Record<string, string | { destination?: string }>} redirects
 * @param {'docs'|'site'} home
 * @returns {string|null}
 */
const redirectAtRoot = (redirects, home) => {
  const value = redirects?.['/'];
  if (value === undefined) return null;
  const destination = typeof value === 'string' ? value : value.destination;
  return `strata: a configured redirect answers \`/\` → ${destination}; remove it from \`redirects\` (home: '${home}' answers \`/\`).`;
};

/**
 * Strata: pages from D1, rendered through Starlight's layout.
 *
 * The page route lives under /docs/ because Starlight always injects its own
 * `[...slug]` and an identical pattern would lose the tie. See docs/decisions/0001-routing.md.
 *
 * @param {StrataOptions} [options]
 * @returns {import('@astrojs/starlight/types').StarlightPlugin}
 */
export function strata(options = {}) {
  // Destructured here rather than in the signature: the declaration the
  // compiler emits for this file is `strata(options?: StrataOptions)` (§2.8).
  const { levels = DEFAULT_LEVELS, home = 'docs' } = options;
  if (levels.length < 1 || levels.length > 9) {
    throw new Error('strata: `levels` must have 1–9 labels');
  }
  if (home !== 'docs' && home !== 'site') {
    // `String` for anything but a string: `JSON.stringify` throws on a BigInt or a
    // cycle and prints NaN as null, and a bad option must read as a config error.
    const shown = typeof home === 'string' ? JSON.stringify(home) : String(home);
    throw new Error(`strata: \`home\` is ${shown}; it must be 'docs' or 'site'`);
  }

  /** @type {import('@astrojs/starlight/types').StarlightPlugin} */
  const plugin = {
    name: 'strata',
    hooks: {
      'config:setup'({ addIntegration, config, logger, updateConfig }) {
        if (config.prerender !== false) {
          logger.warn('Strata needs `prerender: false` in the Starlight config.');
        }
        // The theme is the first `customCss` entry, so an install's own files come
        // after it and can override it.
        updateConfig({ customCss: [THEME, ...(config.customCss ?? [])] });
        // The routes hook gets `{ routes, logger }` and no config (§12 U8), so the
        // root it resolves entrypoints against is captured here.
        let root = '';
        addIntegration({
          name: 'strata-routes',
          hooks: {
            'astro:config:setup': ({ addMiddleware, config: astro, injectRoute, updateConfig }) => {
              const redirect = redirectAtRoot(astro.redirects, home);
              if (redirect) throw new Error(redirect);
              root = fileURLToPath(astro.root);
              // §2.3: the request middleware ships in the package, so the plugin
              // registers it; Astro resolves only `<srcDir>/middleware` on its own.
              // `pre` keeps today's order: Starlight's locals, then this.
              addMiddleware({ entrypoint: new URL('./middleware.ts', import.meta.url), order: 'pre' });
              // F13: the one ladder the runtime sees is this list, as a virtual
              // module (`src/levels.ts` re-exports it).
              updateConfig({ vite: { plugins: [configPlugin(levels)] } });
              // §6: one route answers `/`, and which one is the install's choice.
              if (home === 'docs') injectRoute({ pattern: '/', entrypoint: route('home.ts') });
              injectRoute({ pattern: '/docs/[...slug]', entrypoint: route('Page.astro') });
              // One 404 renderer (K2). Starlight's own 404 route is disabled by the install.
              injectRoute({ pattern: '/404', entrypoint: route('NotFound.astro') });
              injectRoute({ pattern: '/_strata/search', entrypoint: route('search.ts') });
              injectRoute({ pattern: '/_strata/files/[id]', entrypoint: route('files.ts') });
              injectRoute({ pattern: '/_strata/api/[...rest]', entrypoint: route('api.ts') });
              injectRoute({ pattern: '/_strata/admin/import', entrypoint: route('import.ts') });
              // N1: the control plane's project projection (operator token, K15).
              injectRoute({ pattern: '/_strata/admin/projects', entrypoint: route('projects.ts') });
              // N3 (§6.4): the plain-.md upload (an editor session, K8) and the manual trigger (operator token, K15).
              injectRoute({ pattern: '/_strata/admin/upload', entrypoint: route('admin-upload.ts') });
              injectRoute({ pattern: '/_strata/admin/trigger', entrypoint: route('admin-trigger.ts') });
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
            // §6 check 2: the routes Astro actually resolved. A throw here fails the
            // build before any bundling (§12 U8).
            'astro:routes:resolved': ({ routes }) => {
              const problem = homeProblem({ home, homeEndpoint: HOME_ENDPOINT, root, routes });
              if (problem) throw new Error(problem);
            },
          },
        });
      },
    },
  };

  return plugin;
}
