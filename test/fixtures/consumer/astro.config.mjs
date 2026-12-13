// @ts-check
import cloudflare from '@astrojs/cloudflare';
import starlight from '@astrojs/starlight';
import { defineConfig } from 'astro/config';
import { strata } from '@nevrlabs/strata';

// The fixture keeps its local D1 and R2 state in a directory of its own, never
// the default shared `.wrangler/state` (design v0.7 §1, §10 S1); `--persist-to`
// in the workflow names the same directory.
const LOCAL_STATE = '.wrangler/consumer';

export default defineConfig({
  output: 'server',
  adapter: cloudflare({ persistState: { path: LOCAL_STATE } }),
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
