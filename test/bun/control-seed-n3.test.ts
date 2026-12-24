/**
 * N3 — fills a fresh control data directory for the N3 HTTP probes (`test/bun/n3-probes.sh`)
 * through the real registry store: a site with its own operator token, a pull project, a sealed
 * `github_pull` credential and the source that links them. Run before the control entry boots:
 *
 *   STRATA_DATA_DIR=/abs/path STRATA_REGISTRY_KEY=<throwaway> N3_SITE_TOKEN=<token> \
 *     bun test ./test/bun/control-seed-n3.test.ts
 *
 * The seal is the store's own (`putSecret` → `sealSecret`), so the probes read back exactly
 * what production unseals.
 */
import { expect, it, mock } from 'bun:test';
import { createHash } from 'node:crypto';

import { closeOpenRegistries, openBunRegistry } from '../../src/store/registry/bun-registry';
import { closeBunEnv, initBunControlEnv } from '../../src/store/bun-env';

const dataDir = process.env.STRATA_DATA_DIR;
if (!dataDir) throw new Error('STRATA_DATA_DIR is required');
const siteToken = process.env.N3_SITE_TOKEN;
if (!siteToken) throw new Error('N3_SITE_TOKEN is required');

// STRATA_REGISTRY_KEY comes from the process environment (the same throwaway the control
// entry boots with); the store reads it, this file never names a read of it (K16) — a missing
// key fails the first seal with the store's own message.
const registry = openBunRegistry(dataDir);
const env = initBunControlEnv(registry);
mock.module('cloudflare:workers', () => ({ env }));

it('seeds the N3 probe rows through the registry store', async () => {
  const { createSite } = await import('../../src/store/registry/sites');
  const { createProject } = await import('../../src/store/registry/projects');
  const { putSecret } = await import('../../src/store/registry/secrets');
  const { createSource } = await import('../../src/store/registry/sources');
  const admin = { sub: 'n3-seed', perms: ['site:create', 'site:admin', 'build:run'] as const };

  const sha = (value: string) => createHash('sha256').update(value).digest('hex');
  const site = await createSite(admin, {
    slug: 'n3-probe-site',
    name: 'N3 probe site',
    runtime: 'bun',
    operator_token_sha256: sha(siteToken),
  });
  // A second site with its own token: the probes prove one site's token never reads another's.
  const other = await createSite(admin, {
    slug: 'n3-probe-other',
    name: 'N3 probe site (other)',
    runtime: 'bun',
    operator_token_sha256: sha(`${siteToken}-other`),
  });
  const project = await createProject(admin, { site_id: site.id, slug: 'pull', source_kind: 'github_pull' });
  // A throwaway credential shape; nothing authenticates with it.
  const secret = await putSecret(admin, {
    project_id: project.id,
    kind: 'github_pull',
    name: 'github-pull',
    plaintext: JSON.stringify({ app_id: '123456', private_key: '-----BEGIN PRIVATE KEY-----\nthrowaway\n-----END PRIVATE KEY-----', installation_id: '42' }),
  });
  await createSource(admin, { project_id: project.id, kind: 'github_pull', repo: 'acme/docs', ref: 'main', credential_id: secret.id });

  console.log(`N3_SEED site_id=${site.id} other_site_id=${other.id} project_id=${project.id} secret_id=${secret.id}`);
  expect(site.id).toBeGreaterThan(0);
  expect(other.id).not.toBe(site.id);
  expect(project.id).toBeGreaterThan(0);
  // Closed before the control entry opens the same file.
  closeBunEnv();
  closeOpenRegistries();
});
