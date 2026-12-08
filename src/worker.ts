import { handle } from '@astrojs/cloudflare/handler';

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext) {
    return handle(request, env, ctx);
  },
  // P4: reconcile sync sources here.
  async scheduled(_event: ScheduledController, _env: Env, _ctx: ExecutionContext) {},
};
