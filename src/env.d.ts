/// <reference path="../.astro/types.d.ts" />
/// <reference types="astro/client" />

declare namespace App {
  interface Locals {
    reader: import('./store/types').Reader;
    /**
     * §6: the forced IdP re-check before a level drop. The middleware closes
     * over the env (K1), so routes get the capability, never the secrets.
     */
    refreshNow?: () => Promise<import('./store/types').Reader>;
    /** Set by the Cloudflare adapter; `waitUntil` is how K12 audits a read. */
    cfContext?: ExecutionContext;
  }
}

declare namespace Cloudflare {
  interface Env {
    /** K15: set as a Worker secret; unset means the operator route 404s. */
    OPERATOR_TOKEN?: string;
  }
}
