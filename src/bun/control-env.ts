/**
 * R2 — the control plane's Bun bindings (design v0.8 §3.1 543-545, D2). The
 * Bun env itself is `src/store/bun-env.ts`; `src/control/**` imports no store
 * module but the registry's (K1, D9 (iii)), so the control entry reaches it
 * through here — the same Bun-only tree the site's entry uses (`src/bun/**`).
 */
export { closeBunEnv, initBunControlEnv, type ControlBunEnv } from '../store/bun-env';
