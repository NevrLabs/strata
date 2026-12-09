import { handle } from '@astrojs/cloudflare/handler';

import { reconcile, syncConfig, type SyncEnv } from './sync/reconcile';

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext) {
    return handle(request, env, ctx);
  },
  // §6: poll each sync source every 10 minutes. Without the GitHub App secrets
  // the cron logs and returns; sync is optional (G4).
  async scheduled(_event: ScheduledController, env: Env, _ctx: ExecutionContext) {
    const cfg = syncConfig(env as SyncEnv);
    if (!cfg) {
      console.log('sync: not configured');
      return;
    }
    await reconcile(cfg);
  },
};
