/**
 * N3 fix 1 (M3) — the runtime wiring of the tick, as a check on source shape: the Workers entry
 * (`src/push-worker.ts`) carries `scheduled` and awaits the tick in it; the Bun site entry
 * (`src/bun/entry.ts`) starts the timer and awaits its `stop()` on shutdown. Neither module can be
 * imported here (the Workers handler and Astro's server entrypoint), so each is inlined with Vite's
 * `?raw`, as `test/registry/signature.test.ts` does, and read with comments removed — a call in a
 * comment is not wiring. Deleting either call turns this red.
 */
import { describe, expect, it } from 'vitest';

import entrySource from '../../src/bun/entry.ts?raw';
import pushWorkerSource from '../../src/push-worker.ts?raw';

/** The code without `//` and `/* *\/` comments, so prose naming a call is not read as the call. */
function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
}

describe('N3 — the tick is wired on both runtimes (§6.3)', () => {
  it('n3-wiring-workers-scheduled: the push-only entry exports a scheduled handler that awaits the tick', () => {
    const workers = code(pushWorkerSource);
    expect(workers).toMatch(/import \{[^}]*\btick\b[^}]*\} from '\.\/sync\/tick'/);
    expect(workers).toMatch(/async scheduled\(/);
    expect(workers).toMatch(/await tick\(\{ runtime: 'cloudflare' \}\)/);
  });

  it('n3-wiring-bun-entry: the Bun site entry starts the tick timer and stops and drains it on shutdown', () => {
    const entry = code(entrySource);
    expect(entry).toMatch(/import \{ startTick \} from '\.\/tick'/);
    expect(entry).toMatch(/^const ticker = startTick\(\);$/m);
    // Inside the shutdown handler, after the listener stops: the running tick is awaited before the database closes.
    expect(entry).toMatch(/await server\.stop\(true\);\s*await ticker\.stop\(\);\s*closeBunEnv\(\);/);
  });
});
