// @ts-check
import cloudflare from '@astrojs/cloudflare';
import starlight from '@astrojs/starlight';
import { defineConfig } from 'astro/config';

import { strata } from './src/plugin/index.ts';

export default defineConfig({
  output: 'server',
  adapter: cloudflare(),
  // Hovering a link must not render (and audit) a page.
  prefetch: false,
  security: {
    csp: {
      // Directives a <meta> CSP cannot carry are set as a header by src/middleware.ts.
      directives: ["default-src 'self'", "img-src 'self' data:", "form-action 'self'"],
      // Starlight styles use inline style attributes.
      styleDirective: { resources: ["'self'", "'unsafe-inline'"] },
    },
  },
  integrations: [
    starlight({
      title: 'Entelechia Wiki',
      prerender: false,
      pagefind: false,
      disable404Route: true,
      components: { Search: './src/components/Search.astro' },
      plugins: [strata()],
    }),
  ],
});
