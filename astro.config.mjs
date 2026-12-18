// @ts-check
import starlight from '@astrojs/starlight';
import { defineConfig } from 'astro/config';

import { strata } from './src/plugin/index.js';

// The install's ladder (F13): the plugin publishes it as `virtual:strata/config`,
// which `src/levels.ts` re-exports to the runtime.
const LEVELS = ['Public', 'Internal', 'Confidential', 'Restricted'];

// Build-time adapter switch (design v0.8 §2.1): unset keeps the Cloudflare Worker;
// `bun` loads the Bun server adapter; any other value fails the config.
const ADAPTER = process.env.STRATA_ADAPTER ?? 'cloudflare';
if (ADAPTER !== 'cloudflare' && ADAPTER !== 'bun') {
  throw new Error(`STRATA_ADAPTER must be 'cloudflare' or 'bun', got '${ADAPTER}'`);
}
const adapter =
  ADAPTER === 'bun'
    ? (await import('./src/bun/adapter.js')).default()
    : (await import('@astrojs/cloudflare')).default();

export default defineConfig({
  output: 'server',
  adapter,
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
