/**
 * The Bun build's `cloudflare:workers` module: Strata's code imports only
 * `env`, which resolves to the Bun bindings (design v0.8 §2.1, B2).
 */
export { env } from '../store/bun-env';
