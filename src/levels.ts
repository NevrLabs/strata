/**
 * The install's classification ladder. `astro.config.mjs` passes this list to
 * `strata({ levels })` and the runtime reads the same list for K12 (views at the
 * top level are audited) and for the operator's clearance.
 */
export const LEVELS = ['Public', 'Internal', 'Confidential', 'Restricted'];

/** The highest level in this install. A read at this level is audited (K12). */
export const TOP_LEVEL = LEVELS.length;
