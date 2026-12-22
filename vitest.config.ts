import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { configDefaults, defineConfig } from 'vitest/config';

import { configPlugin } from './src/plugin/config.ts';

/** The ladder the test install runs with; the fixtures' `TOP` comes from it. */
const LEVELS = ['Public', 'Internal', 'Confidential', 'Restricted'];

/**
 * Tests run inside the Workers runtime (real D1, real R2) so `src/store/` can
 * keep using `env` from `cloudflare:workers` exactly as it does in production.
 */
export default defineConfig({
  plugins: [
    // The same virtual module the plugin registers, so `src/levels.ts` resolves.
    configPlugin(LEVELS),
    cloudflareTest(async () => ({
      miniflare: {
        compatibilityDate: '2026-12-01',
        compatibilityFlags: ['nodejs_compat'],
        d1Databases: ['DB', 'MIGRATION_DB', 'REGISTRY'],
        r2Buckets: ['FILES'],
        bindings: {
          TEST_MIGRATIONS: await readD1Migrations('./migrations'),
          TEST_REGISTRY_MIGRATIONS: await readD1Migrations('./migrations/registry'),
          OPERATOR_TOKEN: 'test-operator-token',
          // Throwaway test key (32 bytes, base64) — not a real secret (R1, L4).
          STRATA_REGISTRY_KEY: 'QUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUE=',
          // Throwaway bearer keys (32 zero bytes, 32 one bytes — not secrets; R2, D3).
          STRATA_BEARER_KEYS:
            'test-k1:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=,test-k0:AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=',
          STRATA_OPERATORS: 'op-seed-1,op-seed-2',
        },
      },
    })),
  ],
  test: {
    setupFiles: ['./test/setup.ts'],
    // The Bun store's harness runs under Bun only (the no-Node job in ci.yml).
    exclude: [...configDefaults.exclude, 'test/bun/**'],
  },
});
