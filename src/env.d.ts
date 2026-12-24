/// <reference types="astro/client" />
/// <reference path="./virtual.d.ts" />

declare namespace App {
  interface Locals {
    reader: import('./store/types').Reader;
    /** Set by the one 404 renderer: this page is a not-found, rewritten or served directly. */
    notFound?: boolean;
    /**
     * §6: the forced IdP re-check before a level drop. The middleware closes
     * over the env (K1), so routes get the capability, never the secrets.
     */
    refreshNow?: () => Promise<import('./store/types').Reader>;
  }
}

declare namespace Cloudflare {
  interface Env {
    /** K15: set as a Worker secret; unset means the operator route 404s. */
    OPERATOR_TOKEN?: string;
    /** R1 (design v0.8 §4.1, L14): the registry database; read only by `src/store/registry/`. */
    REGISTRY?: D1Database;
    /** R1 (L4): the registry's sealing key, 32 bytes base64; optional for the site Worker. */
    STRATA_REGISTRY_KEY?: string;
    /** R2 (D3, §3.3 607): `kid:key,kid:key`, base64 32-byte keys — read only by `src/auth/cli-bearer.ts`. */
    STRATA_BEARER_KEYS?: string;
    /** R2 (D6, L5): the seeded operator subs, comma-separated. */
    STRATA_OPERATORS?: string;
    /** R2 (G6): the deployment-set public origin for IdP-facing URLs; unset → request origin. */
    STRATA_PUBLIC_ORIGIN?: string;
    /** N3 (design v0.8 §3.1, L2, §6.3): the control plane's service API — the site's tick releases its pull credential, takes its lease and queues builds there; unset → the site pulls nothing. */
    STRATA_REGISTRY_URL?: string;
    /** N3 (L6): the site's audit retention in days; unset or 0 keeps every row (the default). */
    AUDIT_RETENTION_DAYS?: string;
  }
}
