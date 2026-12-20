// @ts-check
import starlight from '@astrojs/starlight';
import { defineConfig } from 'astro/config';
import { strata } from '@nevrlabs/strata';

// The fixture keeps its local D1 and R2 state in a directory of its own, never
// the default shared `.wrangler/state` (design v0.7 §1, §10 S1); `--persist-to`
// in the workflow names the same directory.
const LOCAL_STATE = '.wrangler/consumer';

// Build-time adapter switch (design v0.8 §2.1): unset keeps the Cloudflare
// Worker; `bun` loads the packed package's Bun adapter; any other value fails.
const ADAPTER = process.env.STRATA_ADAPTER ?? 'cloudflare';
if (ADAPTER !== 'cloudflare' && ADAPTER !== 'bun') {
  throw new Error(`STRATA_ADAPTER must be 'cloudflare' or 'bun', got '${ADAPTER}'`);
}
const adapter =
  ADAPTER === 'bun'
    ? (await import('@nevrlabs/strata/bun')).default()
    : (await import('@astrojs/cloudflare')).default({ persistState: { path: LOCAL_STATE } });

export default defineConfig({
  output: 'server',
  adapter,
  prefetch: false,
  session: false,
  integrations: [
    starlight({
      title: 'Strata consumer fixture',
      prerender: false,
      pagefind: false,
      disable404Route: true,
      components: {
        Search: '@nevrlabs/strata/components/Search.astro',
        SocialIcons: '@nevrlabs/strata/components/SignIn.astro',
      },
      plugins: [strata({ levels: ['Public', 'Internal', 'Confidential', 'Restricted'] })],
    }),
  ],
});
