// @ts-check
import cloudflare from '@astrojs/cloudflare';
import starlight from '@astrojs/starlight';
import { defineConfig } from 'astro/config';

/**
 * §6's proof, as real builds: `run.sh` assembles one case per directory from
 * this fixture and runs `astro build` in it. Two variables choose the case:
 *
 * - `STRATA_HOME_CASE` — the `home` option, then optional flags, comma
 *   separated. `docs` or `site` (or `x`, the invalid value); `,competitor` lists
 *   an integration that claims `/` too; `,redirect` configures
 *   `redirects: { '/': '/docs/' }`.
 * - `STRATA_HOME_PLUGIN` — the module `strata` comes from: the absolute path of
 *   the checkout's `src/plugin/index.js` (root shape) or `@nevrlabs/strata`
 *   (packed shape). It is read here rather than written, so one file serves both.
 */
const [home, ...flags] = (process.env.STRATA_HOME_CASE ?? 'site').split(',');
const { strata } = await import(process.env.STRATA_HOME_PLUGIN ?? './src/plugin/index.js');
const competitor = flags.includes('competitor') ? (await import('./src/competitor.mjs')).default : null;

export default defineConfig({
  output: 'server',
  adapter: cloudflare(),
  prefetch: false,
  session: false,
  redirects: flags.includes('redirect') ? { '/': '/docs/' } : {},
  integrations: [
    ...(competitor ? [competitor()] : []),
    starlight({
      title: 'Strata home fixture',
      prerender: false,
      pagefind: false,
      disable404Route: true,
      plugins: [strata({ home })],
    }),
  ],
});
