/**
 * H2 — the Bun boot contract (design v0.8 §3.2; K16): one validated source.
 * The tree is checked before the env file is read, a process setting that
 * disagrees with the file is refused, and a provisioned site (one with an env
 * file) requires STRATA_EXPECTED_HOST. `loadBunEnvFile` is the contract
 * `initBunEnv` (and so `entry.ts`) calls at boot; it is tested here with a
 * temp root per case.
 */
import { describe, expect, it } from 'vitest';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { loadBunEnvFile } from '../../src/store/bun-env-file';

const OPERATOR = 'operator-token-0123456789abcdef';
const SESSION = 'session-secret-0123456789abcdef';

function envText(id = '7', overrides: Record<string, string | null> = {}): string {
  const lines: (string | null)[] = [
    `STRATA_SITE_ID=${id}`,
    'STRATA_SITE_SLUG=site',
    'STRATA_EXPECTED_HOST=site.example.test',
    'OIDC_ISSUER=https://idp.example.test',
    'OIDC_CLIENT_ID=site-client',
    'OIDC_CLIENT_SECRET=site-client-secret-0123456789',
    `SESSION_SECRET=${SESSION}`,
    `OPERATOR_TOKEN=${OPERATOR}`,
  ];
  for (const [key, value] of Object.entries(overrides)) {
    const index = lines.findIndex((line) => line?.startsWith(`${key}=`));
    if (value === null) {
      if (index >= 0) lines.splice(index, 1);
    } else if (index >= 0) {
      lines[index] = `${key}=${value}`;
    } else {
      lines.push(`${key}=${value}`);
    }
  }
  return `${lines.filter((line): line is string => line !== null).join('\n')}\n`;
}

function tempRoot(prefix: string): string {
  const base = mkdtempSync(`/tmp/${prefix}`);
  chmodSync(base, 0o700);
  return base;
}

function siteTree(id = '7', text = envText(id)): { base: string; dir: string } {
  const base = tempRoot('strata-boot-');
  const dir = join(base, id);
  mkdirSync(dir, { mode: 0o700 });
  chmodSync(dir, 0o700);
  writeFileSync(join(dir, 'env'), text, { mode: 0o600 });
  chmodSync(join(dir, 'env'), 0o600);
  return { base, dir };
}

describe('Bun boot contract (H2)', () => {
  it('checks the tree before reading the env file (a symlinked root is refused and nothing loads)', () => {
    const site = siteTree('7');
    const other = tempRoot('strata-boot-link-');
    try {
      const link = join(other, '7');
      symlinkSync(site.dir, link);
      const env: Record<string, string | undefined> = {};
      expect(() => loadBunEnvFile(link, env)).toThrow(/symlink/);
      expect(Object.keys(env)).toEqual([]);
    } finally {
      rmSync(site.base, { recursive: true, force: true });
      rmSync(other, { recursive: true, force: true });
    }
  });

  it('refuses a process setting that disagrees with the env file and accepts a matching one', () => {
    const site = siteTree('7');
    try {
      expect(() => loadBunEnvFile(site.dir, { OPERATOR_TOKEN: 'a-different-operator-token' })).toThrow(
        /conflicts|disagrees/i,
      );
      const matching: Record<string, string | undefined> = { OPERATOR_TOKEN: OPERATOR };
      expect(loadBunEnvFile(site.dir, matching)).toBe(true);
      expect(matching.SESSION_SECRET).toBe(SESSION);
    } finally {
      rmSync(site.base, { recursive: true, force: true });
    }
  });

  it('refuses a provisioned site without STRATA_EXPECTED_HOST and leaves a legacy process-only tree alone', () => {
    const noHost = siteTree('7', envText('7', { STRATA_EXPECTED_HOST: null }));
    const legacy = tempRoot('strata-boot-legacy-');
    try {
      expect(() => loadBunEnvFile(noHost.dir, {})).toThrow(/STRATA_EXPECTED_HOST/);
      // Absence of the env file is the documented legacy process-only start.
      expect(loadBunEnvFile(legacy, {})).toBe(false);
    } finally {
      rmSync(noHost.base, { recursive: true, force: true });
      rmSync(legacy, { recursive: true, force: true });
    }
  });
});
