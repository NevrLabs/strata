/**
 * Spike #46b-2: what `import { env } from 'cloudflare:workers'` resolves to in
 * the Bun server build. Strata's code imports only `env`.
 *
 * `waitUntil`: Bun has no Workers scheduler. The one call site
 * (`src/plugin/http.ts` `auditTopRead`) already handles its absence by awaiting
 * the audit inline before the response is returned, so that stays the
 * behaviour; this export exists only for the module's shape and logs a
 * rejection rather than dropping it silently.
 */
export { env } from '../store/bun-env';

export function waitUntil(promise: Promise<unknown>): void {
  void promise.catch((error) => console.error('strata-bun: waitUntil rejected', error));
}
