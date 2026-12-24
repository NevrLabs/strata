/**
 * R1 — the registry's sites, projects, sources and operators stores (design
 * v0.8 §4.1, §4.3, §5; L5, K16): each write batches its audit row with the
 * actor's sub, slug collisions answer 409, `Site` never carries the token
 * hash, and permissions are parsed at the boundary.
 */
import { afterEach, describe, expect, it } from 'vitest';

import { getOperator, insertOperator, listOperators } from '../../src/store/registry/operators';
import {
  configureProject,
  createProject,
  getProject,
  listProjects,
} from '../../src/store/registry/projects';
import { putSecret, revokeSecret } from '../../src/store/registry/secrets';
import { claimProvisionAttempt } from '../../src/store/registry/provision';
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

afterEach(async () => {
  await execute(`DROP TRIGGER IF EXISTS test_refuse_audit`);
});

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

  it('B1: an attempt claim reserves its id; createSite allocates over sites and attempts', async () => {
    const claimed = await claimProvisionAttempt(admin, `alloc-${Date.now()}`);
    const site = await createSite(admin, { slug: `after-claim-${Date.now()}`, name: 'After claim', runtime: 'bun' });
    expect(site.id).toBe(claimed + 1);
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

  it('F4: setSiteSettings audits changed key names only, never values', async () => {
    const created = await createSite(admin, { slug: 'site-settings-audit', name: 'Before', runtime: 'bun' });
    await setSiteSettings(admin, created.id, { name: 'Value marker name', home: 'site' });
    const audits = await auditRows(created.id, 'site_settings_change');
    expect(audits.length).toBe(1);
    const detail = audits[0].detail_json ?? '';
    expect(detail).toContain('name');
    expect(detail).toContain('home');
    expect(detail).not.toContain('Value marker name');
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

  it('F4: configureProject audits changed key names only, never values', async () => {
    const site = await createSite(admin, { slug: 'configure-audit', name: 'Configure audit', runtime: 'bun' });
    const project = await createProject(admin, {
      site_id: site.id,
      slug: 'docs',
      source_kind: 'github_pull',
    });
    const updated = await configureProject(admin, project.id, { compiler_commit: 'commit-marker-value' });
    expect(updated.compiler_commit).toBe('commit-marker-value');
    const audits = await auditRows(site.id, 'project_configure');
    expect(audits.length).toBe(1);
    expect(audits[0].actor_sub).toBe(admin.sub);
    const detail = audits[0].detail_json ?? '';
    expect(detail).toContain('compiler_commit');
    expect(detail).not.toContain('commit-marker-value');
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

  it('F5: refuses overlapping project prefixes and allows the root and disjoint slugs', async () => {
    const site = await createSite(admin, { slug: 'prefix-site', name: 'Prefixes', runtime: 'bun' });
    // N1's vocabulary: the root project is the reserved slug `root` (the empty
    // prefix); the empty string is no slug, as the site's own validator refuses it.
    const empty = await failure(createProject(admin, { site_id: site.id, slug: '', source_kind: 'upload' }));
    expect(empty).toBeInstanceOf(RegistryError);
    expect((empty as RegistryError).status).toBe(400);
    const root = await createProject(admin, { site_id: site.id, slug: 'root', source_kind: 'wysiwyg' });
    expect(root.slug).toBe('root');
    await createProject(admin, { site_id: site.id, slug: 'docs', source_kind: 'github_pull' });
    const overlap = await failure(
      createProject(admin, { site_id: site.id, slug: 'docs/api', source_kind: 'github_pull' }),
    );
    expect(overlap).toBeInstanceOf(RegistryError);
    expect((overlap as RegistryError).status).toBe(409);
    // The root is exempt from overlap, as it is at the site: `root/api` is its own namespace.
    await createProject(admin, { site_id: site.id, slug: 'root/api', source_kind: 'github_push' });
    const stored = await rows<{ slug: string }>(
      `SELECT slug FROM projects WHERE site_id = ? ORDER BY id`,
      site.id,
    );
    expect(stored.map((row) => row.slug)).toEqual(['root', 'docs', 'root/api']);

    const api = await createProject(admin, { site_id: site.id, slug: 'api', source_kind: 'upload' });
    const renamePatch = { slug: 'docs/api/v1' };
    const rename = await failure(configureProject(admin, api.id, renamePatch as never));
    expect(rename).toBeInstanceOf(RegistryError);
    expect((rename as RegistryError).status).toBe(409);
    expect((await getProject(admin, api.id))?.slug).toBe('api');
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

  it('F4: source writes audit source_create and source_update with key names only', async () => {
    const site = await createSite(admin, { slug: 'source-audit', name: 'Source audit', runtime: 'bun' });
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
    });
    const created = await rows<{ actor_sub: string | null; detail_json: string | null }>(
      `SELECT actor_sub, detail_json FROM registry_audit WHERE action = 'source_create' AND site_id = ?`,
      site.id,
    );
    expect(created.length).toBe(1);
    expect(created[0].actor_sub).toBe(admin.sub);
    const createDetail = created[0].detail_json ?? '';
    expect(createDetail).toContain(`"project_id":${project.id}`);
    expect(createDetail).toContain('github_pull');
    expect(createDetail).toContain('acme/docs');
    expect(createDetail).toContain('main');

    await updateSource(admin, source.id, {
      last_commit: 'secret-value-c1',
      last_ingest_at: '2026-12-01T00:00:00Z',
    });
    const updated = await rows<{ actor_sub: string | null; detail_json: string | null }>(
      `SELECT actor_sub, detail_json FROM registry_audit WHERE action = 'source_update' AND site_id = ?`,
      site.id,
    );
    expect(updated.length).toBe(1);
    expect(updated[0].actor_sub).toBe(admin.sub);
    const updateDetail = updated[0].detail_json ?? '';
    expect(updateDetail).toContain('last_commit');
    expect(updateDetail).toContain('last_ingest_at');
    expect(updateDetail).not.toContain('secret-value-c1');
    expect(updateDetail).not.toContain('2026-12-01T00:00:00Z');
  });

  it('F4: a refused audit leaves the source create uncommitted', async () => {
    const site = await createSite(admin, { slug: 'source-refuse', name: 'Source refuse', runtime: 'bun' });
    const project = await createProject(admin, {
      site_id: site.id,
      slug: 'docs',
      source_kind: 'github_pull',
    });
    await execute(
      `CREATE TRIGGER test_refuse_audit BEFORE INSERT ON registry_audit BEGIN SELECT RAISE(ABORT, 'audit refused'); END;`,
    );
    const error = await failure(
      createSource(admin, { project_id: project.id, kind: 'github_pull', repo: 'acme/r', ref: 'main' }),
    );
    expect(error.message).toContain('audit refused');
    expect(await rows(`SELECT id FROM sources WHERE project_id = ?`, project.id)).toEqual([]);
  });

  it('F4: refuses a credential from another site, another project or a revoked one, writing nothing', async () => {
    const siteA = await createSite(admin, { slug: 'cred-a', name: 'Cred A', runtime: 'bun' });
    const siteB = await createSite(admin, { slug: 'cred-b', name: 'Cred B', runtime: 'bun' });
    const project = await createProject(admin, {
      site_id: siteA.id,
      slug: 'docs',
      source_kind: 'github_pull',
    });
    const projectB = await createProject(admin, {
      site_id: siteB.id,
      slug: 'docs',
      source_kind: 'github_pull',
    });
    const foreign = await putSecret(admin, {
      site_id: siteB.id,
      project_id: projectB.id,
      kind: 'github_pull',
      name: 'foreign',
      plaintext: 'throwaway-test-value',
    });
    const foreignError = await failure(
      createSource(admin, {
        project_id: project.id,
        kind: 'github_pull',
        repo: 'acme/docs',
        ref: 'main',
        credential_id: foreign.id,
      }),
    );
    expect(foreignError).toBeInstanceOf(RegistryError);
    expect((foreignError as RegistryError).status).toBe(409);
    expect(await rows(`SELECT id FROM sources WHERE project_id = ?`, project.id)).toEqual([]);

    const source = await createSource(admin, {
      project_id: project.id,
      kind: 'github_pull',
      repo: 'acme/docs',
      ref: 'main',
    });
    const own = await putSecret(admin, {
      site_id: siteA.id,
      project_id: project.id,
      kind: 'github_pull',
      name: 'own',
      plaintext: 'throwaway-test-value',
    });
    await revokeSecret(admin, own.id);
    // On a project that has no source yet, so only the credential check can
    // refuse it: the one-source-per-project index would hide a lost check.
    // Its own revoked credential, so the project custody check cannot mask revocation.
    const fresh = await createProject(admin, {
      site_id: siteA.id,
      slug: 'fresh',
      source_kind: 'github_pull',
    });
    const freshCred = await putSecret(admin, {
      site_id: siteA.id,
      project_id: fresh.id,
      kind: 'github_pull',
      name: 'fresh-revoked',
      plaintext: 'throwaway-test-value',
    });
    await revokeSecret(admin, freshCred.id);
    const beforeCount = (await rows(`SELECT id FROM sources`)).length;
    const beforeAudits = (await rows(`SELECT id FROM registry_audit WHERE action = 'source_create'`)).length;
    const revokedCreate = await failure(
      createSource(admin, {
        project_id: fresh.id,
        kind: 'github_pull',
        repo: 'acme/other',
        ref: 'dev',
        credential_id: freshCred.id,
      }),
    );
    expect(revokedCreate).toBeInstanceOf(RegistryError);
    expect((revokedCreate as RegistryError).status).toBe(409);
    expect((await rows(`SELECT id FROM sources`)).length).toBe(beforeCount);
    expect((await rows(`SELECT id FROM registry_audit WHERE action = 'source_create'`)).length).toBe(beforeAudits);
    expect(await rows(`SELECT id FROM sources WHERE project_id = ?`, fresh.id)).toEqual([]);
    const revokedUpdate = await failure(updateSource(admin, source.id, { credential_id: own.id }));
    expect(revokedUpdate).toBeInstanceOf(RegistryError);
    expect((revokedUpdate as RegistryError).status).toBe(409);
    expect((await getSource(admin, source.id))?.credential_id).toBeNull();
  });

  it('G1: refuses a sibling project\'s credential on create and update, writing no link or audit', async () => {
    const site = await createSite(admin, { slug: 'cred-sibling', name: 'Cred sibling', runtime: 'bun' });
    const docs = await createProject(admin, { site_id: site.id, slug: 'docs', source_kind: 'github_pull' });
    const api = await createProject(admin, { site_id: site.id, slug: 'api', source_kind: 'github_pull' });
    const docsCred = await putSecret(admin, {
      site_id: site.id,
      project_id: docs.id,
      kind: 'github_pull',
      name: 'docs-pull',
      plaintext: 'throwaway-test-value',
    });

    const beforeCreates = (
      await rows(`SELECT id FROM registry_audit WHERE action = 'source_create' AND site_id = ?`, site.id)
    ).length;
    const createError = await failure(
      createSource(admin, {
        project_id: api.id,
        kind: 'github_pull',
        repo: 'acme/api',
        ref: 'main',
        credential_id: docsCred.id,
      }),
    );
    expect(createError).toBeInstanceOf(RegistryError);
    expect((createError as RegistryError).status).toBe(409);
    expect(await rows(`SELECT id FROM sources WHERE project_id = ?`, api.id)).toEqual([]);
    expect(
      (await rows(`SELECT id FROM registry_audit WHERE action = 'source_create' AND site_id = ?`, site.id))
        .length,
    ).toBe(beforeCreates);

    const apiSource = await createSource(admin, {
      project_id: api.id,
      kind: 'github_pull',
      repo: 'acme/api',
      ref: 'main',
    });
    const beforeUpdates = (
      await rows(`SELECT id FROM registry_audit WHERE action = 'source_update' AND site_id = ?`, site.id)
    ).length;
    const updateError = await failure(updateSource(admin, apiSource.id, { credential_id: docsCred.id }));
    expect(updateError).toBeInstanceOf(RegistryError);
    expect((updateError as RegistryError).status).toBe(409);
    expect((await getSource(admin, apiSource.id))?.credential_id).toBeNull();
    expect(
      (await rows(`SELECT id FROM registry_audit WHERE action = 'source_update' AND site_id = ?`, site.id))
        .length,
    ).toBe(beforeUpdates);

    // A pull credential without an owning project cannot be created through the store at all.
    const noProject = await failure(
      putSecret(admin, {
        site_id: site.id,
        kind: 'github_pull',
        name: 'no-project',
        plaintext: 'throwaway-test-value',
      }),
    );
    expect(noProject).toBeInstanceOf(RegistryError);
    expect((noProject as RegistryError).status).toBe(400);
    expect(await rows(`SELECT id FROM secrets WHERE name = 'no-project'`)).toEqual([]);
  });

  it('F10: refuses a second source for one project with 409 and keeps one row', async () => {
    const site = await createSite(admin, { slug: 'source-one', name: 'One source', runtime: 'bun' });
    const project = await createProject(admin, {
      site_id: site.id,
      slug: 'docs',
      source_kind: 'github_pull',
    });
    await createSource(admin, {
      project_id: project.id,
      kind: 'github_pull',
      repo: 'acme/docs',
      ref: 'main',
    });
    const second = await failure(
      createSource(admin, {
        project_id: project.id,
        kind: 'github_pull',
        repo: 'acme/other',
        ref: 'dev',
      }),
    );
    expect(second).toBeInstanceOf(RegistryError);
    expect((second as RegistryError).status).toBe(409);
    expect(await rows(`SELECT id FROM sources WHERE project_id = ?`, project.id)).toHaveLength(1);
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

  it('F4: insertOperator batches an operator_create audit row with the sub and permission names', async () => {
    await insertOperator(admin, { sub: 'audit-op', name: 'Audit op', perms: ['site:admin', 'build:run'] });
    const audits = await rows<{ actor_sub: string | null; site_id: number | null; detail_json: string | null }>(
      `SELECT actor_sub, site_id, detail_json FROM registry_audit WHERE action = 'operator_create'`,
    );
    const match = audits.find((audit) => (audit.detail_json ?? '').includes('"sub":"audit-op"'));
    expect(match).toBeTruthy();
    expect(match?.actor_sub).toBe(admin.sub);
    expect(match?.detail_json ?? '').toContain('site:admin');
    expect(match?.detail_json ?? '').toContain('build:run');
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
