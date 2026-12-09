/** The ladder module the Strata plugin registers (see `src/plugin/config.ts`). */
declare module 'virtual:strata/config' {
  /** The labels passed to `strata({ levels })`, lowest first. */
  export const LEVELS: string[];
  /** `LEVELS.length`; never a constant in this repo. */
  export const TOP_LEVEL: number;
}
