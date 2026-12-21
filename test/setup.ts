import { env } from 'cloudflare:workers';
import { applyD1Migrations } from 'cloudflare:test';
import type { D1Migration } from '@cloudflare/vitest-plugin';

/**
 * The one test-side exception to K1: the harness applies the real migrations to
 * the ephemeral per-test D1. It is not in the Worker bundle and no test reads or
 * writes D1 outside `src/store/` (and, for the registry, `src/store/registry/`).
 */
const migrations = (env as unknown as { TEST_MIGRATIONS: D1Migration[] }).TEST_MIGRATIONS;
await applyD1Migrations(env.DB, migrations);

const registryMigrations = (env as unknown as { TEST_REGISTRY_MIGRATIONS: D1Migration[] })
  .TEST_REGISTRY_MIGRATIONS;
const registry = env.REGISTRY;
if (!registry) throw new Error('test setup: the REGISTRY binding is missing');
await applyD1Migrations(registry, registryMigrations);
