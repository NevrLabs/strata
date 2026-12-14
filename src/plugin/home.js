// @ts-check
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * §6's second check, as one function the build hook and the unit test share:
 * what is wrong with the routes that answer `/`, or null when the rule holds.
 *
 * Ownership is file identity. Astro reports each route's `entrypoint` relative
 * to the root it resolved it from, so `src/plugin/routes/home.ts` is only the
 * root install's spelling: in a workspace or a packed install it is a
 * parent-relative or `node_modules` path. Both sides are therefore real paths,
 * never strings (§6).
 *
 * @typedef {object} ResolvedRoute
 * @property {string} [pathname] The resolved path; absent for a dynamic or rest route.
 * @property {string} origin `'project'`, `'external'` or `'internal'`.
 * @property {string} type `'page'`, `'endpoint'`, `'redirect'` or `'fallback'`.
 * @property {string} entrypoint The route's file, relative to `root`.
 *
 * @typedef {object} HomeInput
 * @property {'docs'|'site'} home Which route the install wants at `/`.
 * @property {ResolvedRoute[]} routes Every resolved route, as the hook reports them.
 * @property {string} root The project root, as a filesystem path.
 * @property {string} homeEndpoint The plugin's own redirect endpoint, an absolute path.
 */

/**
 * @param {string} path
 * @returns {string|null} The real path, or null when there is no such file.
 */
const real = (path) => {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
};

/**
 * @param {HomeInput} input
 * @returns {string|null} The refusal, ready to throw; null when `/` is what `home` names.
 */
export function homeProblem({ home, routes, root, homeEndpoint }) {
  const expected =
    home === 'site'
      ? { origin: 'project', type: 'page', file: resolve(root, 'src/pages/index.astro') }
      : { origin: 'external', type: 'endpoint', file: homeEndpoint };
  const wanted = `home: '${home}' wants one ${expected.origin} ${expected.type}, ${expected.file}`;
  const at = routes.filter((route) => route.pathname === '/');

  if (at.length === 0) return `strata: no route answers \`/\`; ${wanted}.`;
  if (at.length > 1) {
    const named = at.map((route) => `\n  - ${route.origin} ${route.type} ${route.entrypoint}`).join('');
    return `strata: ${at.length} routes answer \`/\`, not one:${named}\n${wanted}. Remove every one but that.`;
  }

  const [route] = at;
  const identity = real(resolve(root, route.entrypoint));
  const expectedIdentity = real(expected.file);
  if (
    route.origin === expected.origin &&
    route.type === expected.type &&
    // Two files that both do not exist are not the same file.
    identity !== null &&
    identity === expectedIdentity
  ) {
    return null;
  }
  return `strata: \`/\` is answered by ${route.origin} ${route.type} ${route.entrypoint}, not by ${expected.origin} ${expected.type} ${expected.file} — ${wanted}.`;
}
