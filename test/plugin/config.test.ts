import type { StarlightPlugin } from '@astrojs/starlight/types';
import { describe, expect, it } from 'vitest';

import { LEVELS, TOP_LEVEL } from '../../src/levels';
import { CONFIG_ID } from '../../src/plugin/config';
import { strata } from '../../src/plugin/index';

type PluginModule = { name: string; load: (id: string) => string | null };
type Middleware = { entrypoint: string | URL; order: 'pre' | 'post' };
type AstroSetup = (options: {
  addMiddleware: (middleware: Middleware) => void;
  config: { redirects: Record<string, string>; root: URL };
  injectRoute: (route: unknown) => void;
  updateConfig: (update: { vite: { plugins: PluginModule[] } }) => void;
}) => void;
type Integration = { name: string; hooks: { 'astro:config:setup': AstroSetup } };
type Setup = (options: {
  addIntegration: (integration: unknown) => void;
  config: { prerender: boolean };
  logger: { warn: (message: string) => void };
}) => void;

/** Runs the plugin's `config:setup`, then its integration's `astro:config:setup`. */
function run(levels?: string[]): { source: string; middlewares: Middleware[] } {
  const plugin = strata(levels ? { levels } : {}) as StarlightPlugin;
  let integration: Integration | undefined;
  const setup = (plugin.hooks as unknown as Record<string, Setup>)['config:setup'];
  setup({
    addIntegration: (value) => {
      integration = value as Integration;
    },
    config: { prerender: false },
    logger: { warn: () => {} },
  });

  let source = '';
  const middlewares: Middleware[] = [];
  (integration as Integration).hooks['astro:config:setup']({
    addMiddleware: (middleware) => middlewares.push(middleware),
    config: { redirects: {}, root: new URL('file:///site/') },
    injectRoute: () => {},
    updateConfig: ({ vite }) => {
      source = vite.plugins.find((entry) => entry.name === 'strata-config')?.load('\0' + CONFIG_ID) ?? '';
    },
  });
  return { source, middlewares };
}

/** The source the plugin registers as `virtual:strata/config`, for these levels. */
const emitted = (levels?: string[]): string => run(levels).source;

describe('the classification ladder comes from the plugin (F13)', () => {
  it('src/levels.ts re-exports the module the plugin registers', () => {
    expect(LEVELS).toEqual(['Public', 'Internal', 'Confidential', 'Restricted']);
    expect(TOP_LEVEL).toBe(4);
  });

  it('a five-level config gives TOP_LEVEL 5', () => {
    const five = ['Public', 'Internal', 'Confidential', 'Restricted', 'Eyes Only'];
    expect(emitted(five)).toBe(`export const LEVELS = ${JSON.stringify(five)};\nexport const TOP_LEVEL = 5;\n`);
  });

  it('emits the plugin default when the install passes no levels', () => {
    expect(emitted()).toContain('export const TOP_LEVEL = 4;');
  });
});

describe('the request middleware is registered by the plugin (design v0.7 §2.3)', () => {
  it('registers it exactly once, before the site’s own middleware', () => {
    const { middlewares } = run();
    expect(middlewares).toHaveLength(1);
    expect(middlewares[0].order).toBe('pre');
    // A URL, as Astro documents the option: a plain string with the same text would pass the line below.
    expect(middlewares[0].entrypoint).toBeInstanceOf(URL);
    expect(String(middlewares[0].entrypoint)).toMatch(/src\/plugin\/middleware\.ts$/);
  });
});
