// @ts-check
import cloudflare from '@astrojs/cloudflare';
import starlight from '@astrojs/starlight';
import { defineConfig } from 'astro/config';

import { LEVELS } from './src/levels.ts';
import { strata } from './src/plugin/index.ts';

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
      components: { Search: './src/components/Search.astro' },
      plugins: [strata({ levels: LEVELS })],
    }),
  ],
});
