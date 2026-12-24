import { handle } from '@astrojs/cloudflare/handler';

import { tick } from './sync/tick';

/**
 * §2.5: the fetch-only Worker entry, exported as `./worker` — what every new
 * site uses. The pull handler lives in `src/worker.ts` (`./worker/pull`), which
 * only the existing wiki needs.
 *
 * N3 (§6.3): it also carries every server site's scheduled tick — the pull per
 * source row with the credential the registry releases (§3.3, K15) and the
 * audit retention (L6) — so a site ticks whether or not it pulls; the cron
 * trigger is provisioned for every server site (§3.2 step 6). The legacy
 * env-trio pull stays in `./worker/pull` until the cutover (§10).
 */
export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext) {
    return handle(request, env, ctx);
  },
  async scheduled(_event: ScheduledController, _env: Env, _ctx: ExecutionContext): Promise<void> {
    try {
      await tick({ runtime: 'cloudflare' });
    } catch (error) {
      // The lease could not be taken or released: the next tick retries; a
      // held lease is not an error (the tick skipped, §6.3 "skip if busy").
      console.error('strata: tick failed', error);
    }
  },
};
