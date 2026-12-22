import type { CliBearerEnv } from '../auth/cli-bearer';
import type { AuthEnv } from '../auth/config';

/**
 * D1/D2 — the control plane's environment (design v0.8 §3.1, §3.3; §11 R2):
 * the same `AuthEnv` the site's BFF reads, the registry binding and the
 * seeded operators (D6). The bearer keys' name is the CLI bearer's own
 * (`CliBearerEnv`, src/auth/cli-bearer.ts — the one file that reads it); the
 * registry's sealing key is `src/store/registry/secrets.ts`'s and is not read
 * here. On both runtimes `DB` and `REGISTRY` name the one registry database
 * (D2). The single global legacy `OPERATOR_TOKEN` is read nowhere here (§5
 * 791-793: accepted nowhere new).
 */
export interface ControlEnv extends AuthEnv, CliBearerEnv {
  REGISTRY: D1Database;
  STRATA_OPERATORS?: string;
  /** G6: the deployment-set public origin for IdP-facing URLs; unset → the request's. */
  STRATA_PUBLIC_ORIGIN?: string;
}
