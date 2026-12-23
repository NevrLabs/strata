/**
 * N3 — the Bun tick timer (`src/bun/tick.ts`; design v0.8 §2.1 "Scheduled tick", §6.3): it
 * fires on its interval, skips a fire while a tick is still running ("skip if busy"), and
 * `stop()` clears the timer and waits for the running tick before it resolves ("stop and drain
 * on shutdown"). Driven with a fake run so no database or registry is involved.
 */
import { describe, expect, it, mock } from 'bun:test';
import type { TickOptions } from '../../src/sync/tick';

// The timer module reaches the store through `src/sync/tick.ts`, and the store reads `env`
// from the Workers module (substituted here, as the parity harness does); driven with a fake
// run, the timer never reads it.
mock.module('cloudflare:workers', () => ({ env: {} }));
mock.module('virtual:strata/config', () => ({
  LEVELS: ['Public', 'Internal', 'Confidential', 'Restricted'],
  TOP_LEVEL: 4,
}));
const { startTick } = await import('../../src/bun/tick');
const { tick } = await import('../../src/sync/tick');

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Like the real fetch: it never answers unless its signal aborts. */
const hung = (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> =>
  new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject((init.signal as AbortSignal).reason));
  });

describe('N3 — the Bun tick timer (§6.3)', () => {
  it('n3-timer-skips-while-busy-and-drains: fires on its interval, skips while a tick runs, and stop() waits for it', async () => {
    let runs = 0;
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = () => resolve();
    });
    const timer = startTick({
      intervalMs: 5,
      run: async () => {
        runs += 1;
        await gate;
      },
    });

    await wait(60);
    // The first tick still awaits the gate; every fire since was skipped.
    expect(runs).toBe(1);
    expect(timer.busy()).toBe(true);

    let stopped = false;
    const stopping = timer.stop().then(() => {
      stopped = true;
    });
    await wait(30);
    expect(stopped).toBe(false);
    release();
    await stopping;
    expect(timer.busy()).toBe(false);

    const afterStop = runs;
    await wait(40);
    expect(runs).toBe(afterStop);
  });

  it('n3-timer-failing-tick: a failing tick is reported, never thrown, and the timer keeps its turn', async () => {
    const errors: unknown[] = [];
    let runs = 0;
    const timer = startTick({
      intervalMs: 5,
      run: async () => {
        runs += 1;
        throw new Error('tick failed');
      },
      onError: (error) => errors.push(error),
    });
    await wait(80);
    await timer.stop();
    expect(runs).toBeGreaterThan(1);
    expect(errors).toHaveLength(runs);
    expect((errors[0] as Error).message).toBe('tick failed');
  });

  it('n3-timer-stop-is-bounded: stop() returns within the shutdown window while the running tick hangs on a fetch', async () => {
    // The timer hands its tick the signal stop() aborts; spelled through the option types until the fix carries them.
    const tickWithSignal = tick as (options: TickOptions & { signal: AbortSignal }) => Promise<unknown>;
    const run = ((signal: AbortSignal) =>
      tickWithSignal({ runtime: 'bun', registry: { url: 'https://control.test', token: 'throwaway-timer-token' }, fetchImpl: hung, signal })) as unknown as () => Promise<unknown>;
    const errors: unknown[] = [];
    const timer = startTick({ intervalMs: 5, run, onError: (error) => errors.push(error) });
    await wait(30);
    expect(timer.busy()).toBe(true);

    const outcome = await Promise.race([timer.stop().then(() => 'stopped'), wait(2_000).then(() => 'hung')]);

    expect(outcome).toBe('stopped');
    expect(timer.busy()).toBe(false);
    // The aborted tick was reported, never thrown, and the timer never restarted.
    expect(errors).toHaveLength(1);
  });
});
