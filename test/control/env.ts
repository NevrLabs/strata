/**
 * R2 — the control tests' environment (design v0.8 §3.1 543-545, §11 R2; D2,
 * D10). The one test-side file that reads `env.REGISTRY` from
 * `cloudflare:workers` (allowlisted in eslint.config.mjs exactly as
 * test/setup.ts is): the control plane has one database, so `DB` and
 * `REGISTRY` name the registry.
 */
import { env } from 'cloudflare:workers';

import type { ControlEnv } from '../../src/control/env';

export function controlEnv(overrides: Partial<ControlEnv> = {}): ControlEnv {
  const registry = env.REGISTRY;
  if (!registry) throw new Error('test/control/env: the REGISTRY binding is missing');
  return {
    DB: registry,
    REGISTRY: registry,
    OIDC_ISSUER: 'https://idp.control.test',
    OIDC_CLIENT_ID: 'control-client',
    OIDC_CLIENT_SECRET: 'control-client-secret',
    OIDC_PROJECT_ID: 'control-project',
    SESSION_SECRET: 'control-test-session-secret-0123456789',
    STRATA_REGISTRY_KEY: env.STRATA_REGISTRY_KEY,
    STRATA_BEARER_KEYS: env.STRATA_BEARER_KEYS,
    STRATA_OPERATORS: env.STRATA_OPERATORS,
    ...overrides,
  };
}

const COUNTED = ['registry_audit', 'operators', 'sites', 'builds', 'sessions', 'cli_codes'] as const;

/** A row count for the K15 "nothing written" and D6 assertions. */
export async function countRows(table: (typeof COUNTED)[number]): Promise<number> {
  const registry = env.REGISTRY;
  if (!registry) throw new Error('test/control/env: the REGISTRY binding is missing');
  const row = await registry.prepare(`SELECT count(*) AS n FROM ${table}`).first<{ n: number }>();
  return row?.n ?? 0;
}
