// @ts-check
import cloudflare from '@astrojs/cloudflare';
import starlight from '@astrojs/starlight';
import { defineConfig } from 'astro/config';

import { strata } from './src/plugin/index.js';

// The install's ladder (F13): the plugin publishes it as `virtual:strata/config`,
// which `src/levels.ts` re-exports to the runtime.
const LEVELS = ['Public', 'Internal', 'Confidential', 'Restricted'];

export default defineConfig({
  output: 'server',
  adapter: cloudflare(),
  // Hovering a link must not render (and audit) a page.
  prefetch: false,
  // Strata keeps its own sessions in D1; no Astro session KV namespace.
  session: false,
  integrations: [
    starlight({
      title: 'Entelechia Wiki',
      prerender: false,
      pagefind: false,
      disable404Route: true,
      components: { Search: './src/components/Search.astro', SocialIcons: './src/components/SignIn.astro' },
      plugins: [strata({ levels: LEVELS, home: 'docs' })],
    }),
  ],
});
