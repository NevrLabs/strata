// @ts-check

/**
 * F13: `strata({ levels })` is the single source of the classification ladder.
 * The plugin injects the resolved list as a Vite virtual module and
 * `src/levels.ts` re-exports it, so audit thresholds, the operator clearance and
 * the editor labels all read the install's list instead of a constant here.
 */
export const CONFIG_ID = 'virtual:strata/config';

const RESOLVED = '\0' + CONFIG_ID;

/**
 * Structural stand-in for a Vite plugin: `vite` is not a direct dependency, so
 * its type is not resolvable from this package under pnpm's strict layout.
 *
 * @typedef {object} ConfigModulePlugin
 * @property {string} name
 * @property {(id: string) => string | null} resolveId
 * @property {(id: string) => string | null} load
 */

/**
 * @param {readonly string[]} levels
 * @returns {ConfigModulePlugin}
 */
export function configPlugin(levels) {
  return {
    name: 'strata-config',
    /** @param {string} id */
    resolveId: (id) => (id === CONFIG_ID ? RESOLVED : null),
    /** @param {string} id */
    load: (id) =>
      id === RESOLVED
        ? `export const LEVELS = ${JSON.stringify(levels)};\nexport const TOP_LEVEL = ${levels.length};\n`
        : null,
  };
}

// S1 probe: K12 must refuse this line in a .js source.
export const probe = 'DELETE FROM audit';
