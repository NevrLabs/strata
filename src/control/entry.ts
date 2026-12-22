/**
 * R2 — the control plane's Bun entry (design v0.8 §3.1 543-545, L13, §11 R2;
 * D1, D2, D6). `STRATA_DATA_DIR` holds `registry.db`; the one facade is both
 * `REGISTRY` and `DB`. The operators are seeded at boot, before the listener.
 *
 * Settings: `STRATA_DATA_DIR` (required), `HOST` (loopback by default — the
 * listener is cleartext, so expose it only behind the proxy that terminates
 * TLS), `PORT`.
 */
import { closeBunEnv, initBunControlEnv } from '../bun/control-env';
import { closeOpenRegistries, openBunRegistry } from '../store/registry/bun-registry';
import { seedOperators } from '../store/registry/operators';
import { systemActor } from '../store/registry/types';

import type { ControlEnv } from './env';
import worker, { operatorSubs } from './worker';

const dataDir = process.env.STRATA_DATA_DIR;
if (!dataDir) throw new Error('strata-control: STRATA_DATA_DIR is required (the directory holding registry.db)');
const startedAt = Date.now();
// The registry's migrations run once, before the listener exists (R1's opener).
const bindings = initBunControlEnv(openBunRegistry(dataDir));
const env = bindings as unknown as ControlEnv;

const subs = operatorSubs(process.env.STRATA_OPERATORS);
if (subs.length > 0) await seedOperators(systemActor, subs);

const hostname = process.env.HOST ?? '127.0.0.1';
const port = Number(process.env.PORT ?? 4322);
const server = Bun.serve({
  hostname,
  port,
  fetch: (request) => worker.fetch(request, env),
});
console.log(
  `strata-control: listening on http://${hostname}:${server.port} (data ${dataDir}, operators ${subs.length}, boot ${Date.now() - startedAt}ms)`,
);

let closing = false;
const shutdown = async (signal: string): Promise<void> => {
  if (closing) return;
  closing = true;
  console.log(`strata-control: ${signal} received, stopping`);
  await server.stop(true);
  closeBunEnv();
  closeOpenRegistries();
  console.log('strata-control: stopped');
};
process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});
process.on('SIGINT', () => {
  void shutdown('SIGINT');
});
