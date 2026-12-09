import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

/**
 * Tests run inside the Workers runtime (real D1, real R2) so `src/store/` can
 * keep using `env` from `cloudflare:workers` exactly as it does in production.
 */
export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      miniflare: {
        compatibilityDate: '2026-12-01',
        compatibilityFlags: ['nodejs_compat'],
        d1Databases: ['DB'],
        r2Buckets: ['FILES'],
        bindings: {
          TEST_MIGRATIONS: await readD1Migrations('./migrations'),
          OPERATOR_TOKEN: 'test-operator-token',
        },
      },
    })),
  ],
  test: {
    setupFiles: ['./test/setup.ts'],
  },
});
