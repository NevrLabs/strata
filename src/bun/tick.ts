/**
 * N3 — the Bun server's tick timer (design v0.8 §2.1 "Scheduled tick" row, §6.3): the same
 * tick the Workers cron runs, every ten minutes, in process. One timer per process; a tick
 * still running when the next fires is skipped (§6.3 "skip if busy"), and the registry's site
 * lease keeps a Bun timer and a Workers cron from ticking one site. `stop()` clears the timer
 * and waits for a running tick before the database closes ("stop and drain on shutdown").
 */
import { tick, TICK_INTERVAL_MS } from '../sync/tick';

export interface TickTimerOptions {
  intervalMs?: number;
  /** What one tick runs; the default is the site's tick. */
  run?: () => Promise<unknown>;
  onError?: (error: unknown) => void;
}

export interface TickTimer {
  /** True while a tick is running. */
  busy(): boolean;
  /** No further tick starts; a running one is awaited before this resolves. */
  stop(): Promise<void>;
}

export function startTick(options: TickTimerOptions = {}): TickTimer {
  const run = options.run ?? (() => tick({ runtime: 'bun' }));
  const onError = options.onError ?? ((error: unknown) => console.error('strata-bun: tick failed', error));
  let running: Promise<unknown> | null = null;

  const fire = (): void => {
    if (running) return;
    running = run()
      .catch(onError)
      .finally(() => {
        running = null;
      });
  };
  const timer = setInterval(fire, options.intervalMs ?? TICK_INTERVAL_MS);

  return {
    busy: () => running !== null,
    async stop() {
      clearInterval(timer);
      await running;
    },
  };
}
