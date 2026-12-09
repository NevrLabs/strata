/**
 * The install's classification ladder. The plugin builds this module from
 * `strata({ levels })` (F13), and the runtime reads it for K12 (views at the top
 * level are audited) and for the operator's clearance. The names are kept, so
 * every importer is unchanged.
 */
export { LEVELS, TOP_LEVEL } from 'virtual:strata/config';
