import type { StarlightPlugin } from '@astrojs/starlight/types';
import { describe, expect, it } from 'vitest';

import { LEVELS, TOP_LEVEL } from '../../src/levels';
import { CONFIG_ID } from '../../src/plugin/config';
import { strata } from '../../src/plugin/index';

type PluginModule = { name: string; load: (id: string) => string | null };
type AstroSetup = (options: {
  injectRoute: (route: unknown) => void;
  updateConfig: (update: { vite: { plugins: PluginModule[] } }) => void;
}) => void;
type Integration = { name: string; hooks: { 'astro:config:setup': AstroSetup } };
type Setup = (options: {
  addIntegration: (integration: unknown) => void;
  config: { prerender: boolean };
  logger: { warn: (message: string) => void };
}) => void;

/** The source the plugin registers as `virtual:strata/config`, for these levels. */
function emitted(levels?: string[]): string {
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
  (integration as Integration).hooks['astro:config:setup']({
    injectRoute: () => {},
    updateConfig: ({ vite }) => {
      source = vite.plugins.find((entry) => entry.name === 'strata-config')?.load('\0' + CONFIG_ID) ?? '';
    },
  });
  return source;
}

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
