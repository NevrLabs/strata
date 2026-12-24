/**
 * N3 — the Bun server's tick timer (design v0.8 §2.1 "Scheduled tick" row, §6.3): the same
 * tick the Workers cron runs, every ten minutes, in process. One timer per process; a tick
 * still running when the next fires is skipped (§6.3 "skip if busy"), and the registry's site
 * lease keeps a Bun timer and a Workers cron from ticking one site. `stop()` clears the timer,
 * aborts the running tick's signal — every fetch and control-plane call of the tick ends at once
 * (M1, `src/sync/tick.ts`) — and waits for it before the database closes ("stop and drain on
 * shutdown"), so the drain is bounded by the abort, not by a fetch that never answers.
 */
import { tick, TICK_INTERVAL_MS } from '../sync/tick';

export interface TickTimerOptions {
  intervalMs?: number;
  /** What one tick runs; the default is the site's tick. It receives the signal `stop()` aborts. */
  run?: (signal: AbortSignal) => Promise<unknown>;
  onError?: (error: unknown) => void;
}

export interface TickTimer {
  /** True while a tick is running. */
  busy(): boolean;
  /** No further tick starts; the running one is aborted and awaited before this resolves. */
  stop(): Promise<void>;
}

export function startTick(options: TickTimerOptions = {}): TickTimer {
  const run = options.run ?? ((signal: AbortSignal) => tick({ runtime: 'bun', signal }));
  const onError = options.onError ?? ((error: unknown) => console.error('strata-bun: tick failed', error));
  let running: Promise<unknown> | null = null;
  let current: AbortController | null = null;
  let stopping = false;

  const fire = (): void => {
    if (running || stopping) return;
    current = new AbortController();
    running = run(current.signal)
      .catch((error: unknown) => {
        // A tick stopped by shutdown did not fail.
        if (!stopping) onError(error);
      })
      .finally(() => {
        running = null;
        current = null;
      });
  };
  const timer = setInterval(fire, options.intervalMs ?? TICK_INTERVAL_MS);

  return {
    busy: () => running !== null,
    async stop() {
      stopping = true;
      clearInterval(timer);
      // M1: the running tick's fetches end now; the await below is short.
      current?.abort();
      await running;
    },
  };
}
