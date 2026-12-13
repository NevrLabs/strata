import { handle } from '@astrojs/cloudflare/handler';

/**
 * §2.5: the fetch-only Worker entry, exported as `./worker` — what every new
 * site uses. The pull handler lives in `src/worker.ts` (`./worker/pull`), which
 * only the existing wiki needs.
 */
export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext) {
    return handle(request, env, ctx);
  },
};
