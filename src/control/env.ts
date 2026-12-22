import type { AuthEnv } from '../auth/config';

/**
 * D1/D2 — the control plane's environment (design v0.8 §3.1, §3.3; §11 R2):
 * the same `AuthEnv` the site's BFF reads, the registry binding, the bearer
 * keys (D3) and the seeded operators (D6). On both runtimes `DB` and
 * `REGISTRY` name the one registry database (D2). The single global legacy
 * `OPERATOR_TOKEN` is read nowhere here (§5 791-793: accepted nowhere new).
 */
export interface ControlEnv extends AuthEnv {
  REGISTRY: D1Database;
  STRATA_REGISTRY_KEY?: string;
  STRATA_BEARER_KEYS?: string;
  STRATA_OPERATORS?: string;
}
