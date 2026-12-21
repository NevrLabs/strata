/**
 * R1 — the registry's sites, projects, sources and operators stores (design
 * v0.8 §4.1, §4.3, §5; L5, K16): each write batches its audit row with the
 * actor's sub, slug collisions answer 409, `Site` never carries the token
 * hash, and permissions are parsed at the boundary.
 */
import { describe, expect, it } from 'vitest';

import { getOperator, insertOperator, listOperators } from '../../src/store/registry/operators';
import {
  configureProject,
  createProject,
  getProject,
  listProjects,
} from '../../src/store/registry/projects';
import {
  createSite,
  getSite,
  getSiteBySlug,
  listSites,
  setSiteSettings,
  siteTokenHash,
} from '../../src/store/registry/sites';
import { createSource, getSource, listSources, updateSource } from '../../src/store/registry/sources';
import { RegistryError, requirePerm, type Operator } from '../../src/store/registry/types';
import { admin, execute, failure, rows } from './helpers';

async function auditRows(siteId: number, action: string) {
  return rows<{ actor_sub: string | null; site_id: number | null; detail_json: string | null }>(
    `SELECT actor_sub, site_id, detail_json FROM registry_audit WHERE action = ? AND site_id = ? ORDER BY id`,
    action,
    siteId,
  );
}

describe('registry sites store', () => {
  it('createSite returns a Site without operator_token_sha256, stores the hash, and audits site_register', async () => {
    const site = await createSite(admin, {
      slug: 'site-create',
      name: 'Site create',
      runtime: 'cloudflare',
      target: 'cloudflare',
      domain: 'site.example',
      operator_token_sha256: 'hash-abc',
    });
    expect('operator_token_sha256' in site).toBe(false);
    expect(site.slug).toBe('site-create');
    expect(site.home).toBe('docs');
    expect(site.restricted_mode).toBe('hidden');
    expect(await siteTokenHash(admin, site.id)).toBe('hash-abc');

    const audits = await auditRows(site.id, 'site_register');
    expect(audits.length).toBe(1);
    expect(audits[0].actor_sub).toBe(admin.sub);
    expect(audits[0].detail_json ?? '').toContain('site-create');
  });

  it('refuses a duplicate site slug with RegistryError 409', async () => {
    await createSite(admin, { slug: 'site-dup', name: 'First', runtime: 'bun' });
    const error = await failure(createSite(admin, { slug: 'site-dup', name: 'Second', runtime: 'bun' }));
    expect(error).toBeInstanceOf(RegistryError);
    expect((error as RegistryError).status).toBe(409);
    const stored = await rows<{ name: string }>(`SELECT name FROM sites WHERE slug = 'site-dup'`);
    expect(stored).toEqual([{ name: 'First' }]);
  });

  it('getSite, getSiteBySlug and listSites return the Site shape', async () => {
    const created = await createSite(admin, { slug: 'site-read', name: 'Read', runtime: 'bun' });
    expect(await getSite(admin, created.id)).toEqual(created);
    expect(await getSiteBySlug(admin, 'site-read')).toEqual(created);
    expect((await listSites(admin)).map((site) => site.slug)).toContain('site-read');
    expect(await getSite(admin, 999999)).toBeNull();
    expect(await getSiteBySlug(admin, 'no-such-site')).toBeNull();
  });

  it('setSiteSettings updates the projection-visible settings and audits site_settings_change', async () => {
    const created = await createSite(admin, { slug: 'site-settings', name: 'Settings', runtime: 'bun' });
    const updated = await setSiteSettings(admin, created.id, {
      name: 'Renamed site',
      domain: 'renamed.example',
      home: 'site',
      restricted_mode: 'teaser',
    });
    expect(updated).toMatchObject({
      name: 'Renamed site',
      domain: 'renamed.example',
      home: 'site',
      restricted_mode: 'teaser',
    });
    const audits = await auditRows(created.id, 'site_settings_change');
    expect(audits.length).toBe(1);
    expect(audits[0].actor_sub).toBe(admin.sub);

    const missing = await failure(setSiteSettings(admin, 999999, { name: 'Nope' }));
    expect((missing as RegistryError).status).toBe(404);
  });
});

describe('registry projects and sources stores', () => {
  it('createProject and configureProject audit their writes and bump version', async () => {
    const site = await createSite(admin, { slug: 'proj-site', name: 'Projects', runtime: 'bun' });
    const project = await createProject(admin, {
      site_id: site.id,
      slug: 'docs',
      source_kind: 'github_pull',
      compiler_repo: 'acme/compiler',
    });
    expect(project.version).toBe(1);
    expect(project.site_id).toBe(site.id);
    expect((await auditRows(site.id, 'project_create')).length).toBe(1);

    const configured = await configureProject(admin, project.id, {
      compiler_path: 'src/compiler.ts',
      compiler_commit: 'abc123',
      compiler_sha256: 'sha-abc',
    });
    expect(configured.version).toBe(2);
    expect(configured.compiler_path).toBe('src/compiler.ts');
    expect(configured.compiler_commit).toBe('abc123');
    expect(configured.compiler_sha256).toBe('sha-abc');
    const configureAudits = await auditRows(site.id, 'project_configure');
    expect(configureAudits.length).toBe(1);
    expect(configureAudits[0].actor_sub).toBe(admin.sub);

    expect(await getProject(admin, project.id)).toEqual(configured);
    expect((await listProjects(admin, site.id)).map((row) => row.id)).toEqual([project.id]);
  });

  it('refuses a duplicate (site_id, slug) with RegistryError 409', async () => {
    const site = await createSite(admin, { slug: 'proj-dup', name: 'Dups', runtime: 'bun' });
    await createProject(admin, { site_id: site.id, slug: 'docs', source_kind: 'upload' });
    const error = await failure(
      createProject(admin, { site_id: site.id, slug: 'docs', source_kind: 'wysiwyg' }),
    );
    expect(error).toBeInstanceOf(RegistryError);
    expect((error as RegistryError).status).toBe(409);
  });

  it('creates, reads, updates and lists sources', async () => {
    const site = await createSite(admin, { slug: 'source-site', name: 'Sources', runtime: 'bun' });
    const project = await createProject(admin, {
      site_id: site.id,
      slug: 'docs',
      source_kind: 'github_pull',
    });
    const source = await createSource(admin, {
      project_id: project.id,
      kind: 'github_pull',
      repo: 'acme/docs',
      ref: 'main',
      glob: '**/*.md',
      path_prefix: 'docs',
    });
    expect(source.project_id).toBe(project.id);
    expect(source.repo).toBe('acme/docs');
    expect(source.last_commit).toBeNull();

    const updated = await updateSource(admin, source.id, {
      last_commit: 'c1',
      last_ingest_at: '2026-12-01T00:00:00Z',
    });
    expect(updated.last_commit).toBe('c1');
    expect(updated.last_ingest_at).toBe('2026-12-01T00:00:00Z');
    expect(await getSource(admin, source.id)).toEqual(updated);
    expect((await listSources(admin, project.id)).map((row) => row.id)).toEqual([source.id]);

    const missing = await failure(updateSource(admin, 999999, { last_commit: 'x' }));
    expect((missing as RegistryError).status).toBe(404);
  });
});

describe('registry operators store and requirePerm', () => {
  it('insertOperator, getOperator and listOperators parse perms_json to RegistryPerm[]', async () => {
    const inserted = await insertOperator(admin, {
      sub: 'alice',
      name: 'Alice',
      perms: ['site:admin', 'build:run'],
    });
    expect(inserted).toMatchObject({ sub: 'alice', name: 'Alice', perms: ['site:admin', 'build:run'] });
    expect(await getOperator(admin, 'alice')).toEqual(inserted);
    expect((await listOperators(admin)).map((row) => row.sub)).toContain('alice');
    expect(await getOperator(admin, 'nobody')).toBeNull();

    const duplicate = await failure(
      insertOperator(admin, { sub: 'alice', name: 'Alice again', perms: [] }),
    );
    expect((duplicate as RegistryError).status).toBe(409);

    await execute(`INSERT INTO operators (sub, name, perms_json) VALUES ('bob', 'Bob', '["site:admin"]')`);
    await execute(`UPDATE operators SET perms_json = '["site:unknown"]' WHERE sub = 'bob'`);
    const unknown = await failure(getOperator(admin, 'bob'));
    expect(unknown).toBeInstanceOf(RegistryError);
    expect((unknown as RegistryError).status).toBe(400);
    const unknownInsert = await failure(
      insertOperator(admin, { sub: 'carol', name: 'Carol', perms: ['site:nope' as never] }),
    );
    expect((unknownInsert as RegistryError).status).toBe(400);
  });

  it('requirePerm throws RegistryError 403 when the permission is absent', () => {
    requirePerm(admin, 'site:admin');
    const viewer: Operator = { sub: 'viewer', perms: [] };
    let error: unknown = null;
    try {
      requirePerm(viewer, 'site:create');
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(RegistryError);
    expect((error as RegistryError).status).toBe(403);
  });
});
