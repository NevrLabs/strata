import { env } from 'cloudflare:workers';
import { applyD1Migrations } from 'cloudflare:test';
import type { D1Migration } from '@cloudflare/vitest-plugin';

/**
 * The one test-side exception to K1: the harness applies the real migrations to
 * the ephemeral per-test D1. It is not in the Worker bundle and no test reads or
 * writes D1 outside `src/store/`.
 */
const migrations = (env as unknown as { TEST_MIGRATIONS: D1Migration[] }).TEST_MIGRATIONS;

await applyD1Migrations(env.DB, migrations);
