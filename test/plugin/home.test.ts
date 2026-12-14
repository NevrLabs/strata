import fs from 'node:fs';

import type { StarlightPlugin } from '@astrojs/starlight/types';
import { describe, expect, it } from 'vitest';

import { homeProblem } from '../../src/plugin/home';
import { strata } from '../../src/plugin/index';

/**
 * §6's two checks without Astro: the predicate over resolved routes, and the
 * config-time refusals. The hook that runs it inside a build is proved by the
 * fixture builds under `test/fixtures/home/`.
 */

/** A route as `astro:routes:resolved` reports one: `pathname` is undefined for a dynamic or rest route. */
type Route = { pathname?: string; origin: string; type: string; entrypoint: string };

/** One route at `/`: the plugin's endpoint, the `home: 'docs'` answer. */
const home = (route: Partial<Route> = {}): Route => ({
  pathname: '/',
  origin: 'external',
  type: 'endpoint',
  entrypoint: 'src/plugin/routes/home.ts',
  ...route,
});

/** The site's landing page: the `home: 'site'` answer. */
const landing = (route: Partial<Route> = {}): Route => ({
  pathname: '/',
  origin: 'project',
  type: 'page',
  entrypoint: 'src/pages/index.astro',
  ...route,
});

/**
 * Ownership is file identity, so both files have to exist on disk. A fresh tree
 * per test: `/tmp` is per request in the Workers runtime the tests run in.
 */
function tree(): { root: string; homeEndpoint: string; landingPage: string } {
  const root = fs.mkdtempSync('/tmp/strata-home-');
  const homeEndpoint = `${root}/src/plugin/routes/home.ts`;
  const landingPage = `${root}/src/pages/index.astro`;
  fs.mkdirSync(`${root}/src/plugin/routes`, { recursive: true });
  fs.mkdirSync(`${root}/src/pages`, { recursive: true });
  fs.writeFileSync(homeEndpoint, '');
  fs.writeFileSync(landingPage, '');
  return { root, homeEndpoint, landingPage };
}

type Input = Parameters<typeof homeProblem>[0];

type AstroSetup = (options: {
  addMiddleware: (middleware: unknown) => void;
  config: { redirects: Record<string, string>; root: URL };
  injectRoute: (route: { entrypoint: string | URL; pattern: string }) => void;
  updateConfig: (update: unknown) => void;
}) => void;
type Integration = { name: string; hooks: { 'astro:config:setup': AstroSetup } };

/** Runs the plugin's `config:setup`, then its integration's `astro:config:setup`. */
function configure(
  options: { home?: 'docs' | 'site' } = {},
  redirects: Record<string, string> = {},
): { entrypoint: string | URL; pattern: string }[] {
  const plugin = strata(options) as StarlightPlugin;
  let integration: Integration | undefined;
  const setup = (plugin.hooks as unknown as Record<string, (value: unknown) => void>)['config:setup'];
  setup({
    addIntegration: (value: unknown) => {
      integration = value as Integration;
    },
    config: { prerender: false },
    logger: { warn: () => {} },
  });

  const injected: { entrypoint: string | URL; pattern: string }[] = [];
  (integration as Integration).hooks['astro:config:setup']({
    addMiddleware: () => {},
    config: { redirects, root: new URL('file:///site/') },
    injectRoute: (route) => injected.push(route),
    updateConfig: () => {},
  });
  return injected;
}

describe('the resolved routes: exactly one answers `/`, and it is the one `home` names (§6)', () => {
  it('accepts the plugin’s endpoint under `docs`', () => {
    const { root, homeEndpoint } = tree();
    const input: Input = { home: 'docs', homeEndpoint, root, routes: [home()] };
    expect(homeProblem(input)).toBeNull();
  });

  it('accepts the site’s landing page under `site`', () => {
    const { root, homeEndpoint } = tree();
    const input: Input = { home: 'site', homeEndpoint, root, routes: [landing()] };
    expect(homeProblem(input)).toBeNull();
  });

  it('refuses zero routes at `/` under both modes, and says none was found', () => {
    const { root, homeEndpoint } = tree();
    for (const mode of ['docs', 'site'] as const) {
      const input: Input = { home: mode, homeEndpoint, root, routes: [home({ pathname: '/docs/' })] };
      expect(homeProblem(input)).toContain('no route answers `/`');
    }
  });

  it('ignores a rest route: Starlight’s own `[...slug]` has no pathname', () => {
    const { root, homeEndpoint } = tree();
    const rest: Route = { origin: 'external', type: 'page', entrypoint: 'src/plugin/routes/Page.astro' };
    const input: Input = { home: 'docs', homeEndpoint, root, routes: [rest, home()] };
    expect(homeProblem(input)).toBeNull();
  });

  it('refuses two routes, naming each one’s origin, type and entrypoint', () => {
    const { root, homeEndpoint } = tree();
    const competitor: Route = {
      pathname: '/',
      origin: 'external',
      type: 'endpoint',
      entrypoint: 'node_modules/competitor/index.ts',
    };
    const input: Input = { home: 'site', homeEndpoint, root, routes: [landing(), competitor] };
    const message = homeProblem(input);
    expect(message).toContain('2 routes answer `/`');
    expect(message).toContain('project page src/pages/index.astro');
    expect(message).toContain('external endpoint node_modules/competitor/index.ts');
  });

  it('refuses three routes as well', () => {
    const { root, homeEndpoint } = tree();
    const another = (entrypoint: string): Route => ({ pathname: '/', origin: 'external', type: 'endpoint', entrypoint });
    const input: Input = {
      home: 'docs',
      homeEndpoint,
      root,
      routes: [home(), another('src/pages/index.ts'), another('src/other.ts')],
    };
    expect(homeProblem(input)).toContain('3 routes answer `/`');
  });

  it('refuses a route with the wrong origin under `docs`', () => {
    const { root, homeEndpoint } = tree();
    const input: Input = { home: 'docs', homeEndpoint, root, routes: [home({ origin: 'project' })] };
    expect(homeProblem(input)).toContain('`/` is answered by project endpoint');
  });

  it('refuses a route with the wrong type under `docs`', () => {
    const { root, homeEndpoint } = tree();
    const input: Input = { home: 'docs', homeEndpoint, root, routes: [home({ type: 'page' })] };
    expect(homeProblem(input)).toContain('`/` is answered by external page');
  });

  it('refuses a different file under each mode, whatever its origin and type', () => {
    const { root, homeEndpoint } = tree();
    const under = (mode: 'docs' | 'site', route: Route) =>
      homeProblem({ home: mode, homeEndpoint, root, routes: [route] });

    expect(under('docs', home({ entrypoint: 'src/pages/index.astro' }))).toContain('src/pages/index.astro');
    expect(under('site', landing({ entrypoint: 'src/pages/index.ts' }))).toContain('src/pages/index.ts');
  });

  it('compares real paths: a relative spelling and a symlinked root are the same file', () => {
    const { root, homeEndpoint, landingPage } = tree();
    const linked = `${root}-link`;
    fs.symlinkSync(root, linked);

    // The root reached through a symlink, the entrypoint spelled relatively: one
    // file, so the rule holds — a string comparison would see two different paths.
    expect(
      homeProblem({
        home: 'docs',
        homeEndpoint,
        root: linked,
        routes: [home({ entrypoint: './src/plugin/routes/home.ts' })],
      }),
    ).toBeNull();
    expect(homeProblem({ home: 'site', homeEndpoint, root: linked, routes: [landing()] })).toBeNull();

    // A sibling that shares the last segment is not that file.
    fs.writeFileSync(`${root}/src/pages/other.astro`, '');
    expect(fs.realpathSync(landingPage)).not.toBe(fs.realpathSync(`${root}/src/pages/other.astro`));
    expect(
      homeProblem({
        home: 'site',
        homeEndpoint,
        root: linked,
        routes: [landing({ entrypoint: 'src/pages/other.astro' })],
      }),
    ).toContain('src/pages/other.astro');
  });
});

describe("the option (§6): `home` is 'docs' or 'site'", () => {
  it('refuses any other value at call time, naming it and the two accepted ones', () => {
    expect(() => strata({ home: 'x' as unknown as 'docs' })).toThrow(/"x".*'docs' or 'site'/);
  });

  it('accepts the default and both values', () => {
    expect(() => strata()).not.toThrow();
    expect(() => strata({ home: 'docs' })).not.toThrow();
    expect(() => strata({ home: 'site' })).not.toThrow();
  });
});

describe('the injection (§6): `docs` answers `/`, `site` leaves it to the site', () => {
  it('injects exactly one route at `/`, the plugin’s endpoint, under `docs`', () => {
    const at = configure({ home: 'docs' }).filter((route) => route.pattern === '/');
    expect(at).toHaveLength(1);
    expect(String(at[0].entrypoint)).toMatch(/src\/plugin\/routes\/home\.ts$/);
  });

  it('injects the default mode when the install passes no `home`', () => {
    expect(configure().filter((route) => route.pattern === '/')).toHaveLength(1);
  });

  it('injects nothing at `/` under `site`', () => {
    expect(configure({ home: 'site' }).filter((route) => route.pattern === '/')).toHaveLength(0);
  });
});

describe('a configured redirect at `/` (§6 check 1)', () => {
  it('is refused under both modes, naming the redirect', () => {
    for (const mode of ['docs', 'site'] as const) {
      expect(() => configure({ home: mode }, { '/': '/docs/' })).toThrow(/configured redirect.*\/docs\//);
    }
  });

  it('is not refused at any other path', () => {
    expect(() => configure({ home: 'docs' }, { '/start/': '/docs/' })).not.toThrow();
  });
});
