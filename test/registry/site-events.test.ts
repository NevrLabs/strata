/**
 * N3 — the site's calls on the registry store (design v0.8 §3.3 605, §6.1 813-821, §4.3; K12,
 * K15): the pull credential is released with its `credential_release` row in the same
 * transaction, a trigger's event writes the `builds` row with `project_trigger` and
 * `build_queued` — one queued build per project and kind — and a failed audit insert refuses
 * each write. Runs under vitest's D1 and, through the Bun preload, the facade (one registry per
 * file there, so every assertion is scoped to its own site).
 */
import { describe, expect, it } from 'vitest';

import { createProject } from '../../src/store/registry/projects';
import { createSource } from '../../src/store/registry/sources';
import { putSecret, revokeSecret } from '../../src/store/registry/secrets';
import { createSite } from '../../src/store/registry/sites';
import { queueBuild } from '../../src/store/registry/builds';
import { finishBuild, queueBuildOnce, releasePullCredential } from '../../src/store/registry/site-events';
import type { Operator } from '../../src/store/registry/types';
import { admin, execute, failure, rows } from './helpers';

/** A throwaway credential for the sealed secret; not a real key. */
const PLAINTEXT = JSON.stringify({ app_id: '123456', private_key: '-----BEGIN PRIVATE KEY-----\nthrowaway\n-----END PRIVATE KEY-----', installation_id: '42' });

const siteOperator = (siteId: number): Operator => ({ sub: `site:${siteId}`, perms: [] });

async function fixture(slug: string): Promise<{ siteId: number; projectId: number; credentialId: number }> {
  const site = await createSite(admin, { slug, name: `Site ${slug}`, runtime: 'bun' });
  const project = await createProject(admin, { site_id: site.id, slug: 'pull', source_kind: 'github_pull' });
  const secret = await putSecret(admin, {
    project_id: project.id,
    kind: 'github_pull',
    name: 'github-pull',
    plaintext: PLAINTEXT,
  });
  await createSource(admin, {
    project_id: project.id,
    kind: 'github_pull',
    repo: 'acme/docs',
    ref: 'main',
    credential_id: secret.id,
  });
  return { siteId: site.id, projectId: project.id, credentialId: secret.id };
}

describe('N3 — the site\'s calls on the registry (§3.3, §6.1; K12, K15)', () => {
  it('n3-audit-credential-release: the release unseals the project\'s credential and writes credential_release in the same transaction', async () => {
    const f = await fixture('n3-release-ok');

    const released = await releasePullCredential(siteOperator(f.siteId), f.siteId, f.projectId);

    expect(released).toEqual({ app_id: '123456', installation_id: '42', private_key: expect.stringContaining('PRIVATE KEY') });
    const audits = await rows<{ actor_sub: string | null; site_id: number | null; detail_json: string | null }>(
      `SELECT actor_sub, site_id, detail_json FROM registry_audit WHERE action = 'credential_release' AND site_id = ?`,
      f.siteId,
    );
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actor_sub: `site:${f.siteId}`, site_id: f.siteId });
    // The row names ids, never the value (K16).
    expect(JSON.parse(audits[0].detail_json ?? 'null')).toEqual({ project_id: f.projectId, credential_id: f.credentialId });
    expect(audits[0].detail_json).not.toContain('PRIVATE KEY');
  });

  it('n3-audit-credential-release-fails-closed: a failed audit insert releases nothing', async () => {
    const f = await fixture('n3-release-fail');
    await execute(`CREATE TRIGGER test_fail_audit BEFORE INSERT ON registry_audit BEGIN SELECT RAISE(ABORT, 'test audit failure'); END`);
    try {
      await failure(releasePullCredential(siteOperator(f.siteId), f.siteId, f.projectId));
    } finally {
      await execute('DROP TRIGGER test_fail_audit');
    }
    expect(await rows(`SELECT id FROM registry_audit WHERE action = 'credential_release' AND site_id = ?`, f.siteId)).toHaveLength(0);
    // Releasable once the audit writes again.
    expect((await releasePullCredential(siteOperator(f.siteId), f.siteId, f.projectId)).installation_id).toBe('42');
  });

  it('n3-k15-release-404: another site\'s project, an unknown project and a revoked credential are the one 404, nothing written', async () => {
    const f = await fixture('n3-release-404');
    const other = await createSite(admin, { slug: 'n3-release-other', name: 'Other', runtime: 'bun' });
    const audits = (await rows(`SELECT id FROM registry_audit`)).length;

    const foreign = await failure(releasePullCredential(siteOperator(other.id), other.id, f.projectId));
    expect(foreign).toMatchObject({ status: 404 });
    const unknown = await failure(releasePullCredential(siteOperator(f.siteId), f.siteId, 999999));
    expect(unknown).toMatchObject({ status: 404 });

    await revokeSecret(admin, f.credentialId);
    const revoked = await failure(releasePullCredential(siteOperator(f.siteId), f.siteId, f.projectId));
    expect(revoked).toMatchObject({ status: 404 });

    // The revoke's own row is the only write.
    expect((await rows(`SELECT id FROM registry_audit`)).length).toBe(audits + 1);
  });

  it('n3-build-queued-once: one queued build per project and kind — the second event returns that row and writes nothing', async () => {
    const f = await fixture('n3-build-once');
    const operator = siteOperator(f.siteId);
    const event = { site_id: f.siteId, project_id: f.projectId, kind: 'ingest' as const, mode: 'server' as const };

    const first = await queueBuildOnce(operator, { ...event, trigger: 'manual' });
    const second = await queueBuildOnce(operator, { ...event, trigger: 'pull' });

    expect(first.created).toBe(true);
    expect(first.build).toMatchObject({ site_id: f.siteId, project_id: f.projectId, kind: 'ingest', trigger: 'manual', state: 'queued', mode: 'server', generation: null });
    expect(second.created).toBe(false);
    expect(second.build.id).toBe(first.build.id);
    expect(await rows(`SELECT id FROM builds WHERE site_id = ?`, f.siteId)).toHaveLength(1);
    const audits = await rows<{ action: string; detail_json: string | null }>(
      `SELECT action, detail_json FROM registry_audit WHERE site_id = ? AND action IN ('project_trigger', 'build_queued')`,
      f.siteId,
    );
    expect(audits.map((row) => row.action).sort()).toEqual(['build_queued', 'project_trigger']);
    const byAction = new Map(audits.map((row) => [row.action, JSON.parse(row.detail_json ?? 'null')]));
    expect(byAction.get('project_trigger')).toEqual({ project_id: f.projectId, trigger: 'manual' });
    expect(byAction.get('build_queued')).toEqual({ kind: 'ingest', trigger: 'manual', mode: 'server', project_id: f.projectId });

    // §3.1: the site's events route is server ingest only — another kind is the one 404.
    const refused = await failure(
      queueBuildOnce(operator, { site_id: f.siteId, project_id: null, kind: 'site', trigger: 'manual', mode: 'server' }),
    );
    expect(refused).toMatchObject({ status: 404 });
    expect(await rows(`SELECT id FROM builds WHERE site_id = ?`, f.siteId)).toHaveLength(1);
  });

  it('n3-audit-build-queued-fails-closed: a failed audit insert leaves no builds row and no audit row', async () => {
    const f = await fixture('n3-build-fail');
    await execute(`CREATE TRIGGER test_fail_audit BEFORE INSERT ON registry_audit BEGIN SELECT RAISE(ABORT, 'test audit failure'); END`);
    try {
      await failure(
        queueBuildOnce(siteOperator(f.siteId), {
          site_id: f.siteId,
          project_id: f.projectId,
          kind: 'ingest',
          trigger: 'manual',
          mode: 'server',
        }),
      );
    } finally {
      await execute('DROP TRIGGER test_fail_audit');
    }
    expect(await rows(`SELECT id FROM builds WHERE site_id = ?`, f.siteId)).toHaveLength(0);
    expect(await rows(`SELECT id FROM registry_audit WHERE site_id = ? AND action = 'build_queued'`, f.siteId)).toHaveLength(0);
    // Queuable once the audit writes again.
    expect(
      (
        await queueBuildOnce(siteOperator(f.siteId), {
          site_id: f.siteId,
          project_id: f.projectId,
          kind: 'ingest',
          trigger: 'manual',
          mode: 'server',
        })
      ).created,
    ).toBe(true);
  });

  it('n3-finish-build: the completion event moves a queued build to its terminal state, with one build_run row in the same transaction — and the next event queues again', async () => {
    const f = await fixture('n3-finish');
    const operator = siteOperator(f.siteId);
    const event = { site_id: f.siteId, project_id: f.projectId, kind: 'ingest' as const, trigger: 'manual' as const, mode: 'server' as const };
    const { build } = await queueBuildOnce(operator, event);

    const ended = await finishBuild(operator, f.siteId, { build_id: build.id, state: 'active', error_category: null });

    expect(ended).toMatchObject({ id: build.id, state: 'active' });
    expect(ended.finished_at).not.toBeNull();
    const audits = await rows<{ status: string; detail_json: string }>(`SELECT status, detail_json FROM registry_audit WHERE action = 'build_run' AND site_id = ?`, f.siteId);
    expect(audits).toEqual([{ status: 'ok', detail_json: JSON.stringify({ build_id: build.id, state: 'active', error_category: null }) }]);
    // Nothing queued any more: the project's next trigger queues a new build and runs.
    const again = await queueBuildOnce(operator, event);
    expect(again.created).toBe(true);
    expect(again.build.id).not.toBe(build.id);
    // A failure carries its category, and its row says so.
    const failed = await finishBuild(operator, f.siteId, { build_id: again.build.id, state: 'failed', error_category: 'pull_failed' });
    expect(failed).toMatchObject({ id: again.build.id, state: 'failed', error_category: 'pull_failed' });
    expect(await rows(`SELECT status FROM registry_audit WHERE action = 'build_run' AND site_id = ?`, f.siteId)).toEqual([{ status: 'ok' }, { status: 'failed' }]);
  });

  it('n3-finish-build-k15: an unknown build and another site\'s are the one 404; a build that already ended is the 409 — nothing written either way', async () => {
    const f = await fixture('n3-finish-404');
    const other = await createSite(admin, { slug: 'n3-finish-other', name: 'Other', runtime: 'bun' });
    const operator = siteOperator(f.siteId);
    const { build } = await queueBuildOnce(operator, { site_id: f.siteId, project_id: f.projectId, kind: 'ingest', trigger: 'manual', mode: 'server' });
    const audits = (await rows(`SELECT id FROM registry_audit`)).length;

    expect(await failure(finishBuild(siteOperator(other.id), other.id, { build_id: build.id, state: 'active', error_category: null }))).toMatchObject({ status: 404 });
    expect(await failure(finishBuild(operator, f.siteId, { build_id: 999999, state: 'active', error_category: null }))).toMatchObject({ status: 404 });
    expect(await rows(`SELECT state FROM builds WHERE id = ?`, build.id)).toEqual([{ state: 'queued' }]);

    await finishBuild(operator, f.siteId, { build_id: build.id, state: 'active', error_category: null });
    expect(await failure(finishBuild(operator, f.siteId, { build_id: build.id, state: 'failed', error_category: null }))).toMatchObject({ status: 409 });
    // One move, one row: the second report wrote nothing.
    expect(await rows(`SELECT state FROM builds WHERE id = ?`, build.id)).toEqual([{ state: 'active' }]);
    expect((await rows(`SELECT id FROM registry_audit`)).length).toBe(audits + 1);
  });

  it('n3-site-events-server-ingest-only: a static deploy build is neither queued nor finished by the site token — the one 404, the row unchanged', async () => {
    const f = await fixture('n3-server-ingest');
    const operator = siteOperator(f.siteId);

    const refusedQueue = await failure(
      queueBuildOnce(operator, { site_id: f.siteId, project_id: f.projectId, kind: 'deploy', trigger: 'manual', mode: 'static' }),
    );
    expect(refusedQueue).toMatchObject({ status: 404 });
    expect(await rows(`SELECT id FROM builds WHERE site_id = ?`, f.siteId)).toHaveLength(0);

    const staged = await queueBuild(admin, {
      site_id: f.siteId,
      project_id: f.projectId,
      kind: 'deploy',
      trigger: 'manual',
      mode: 'static',
    });
    const refusedFinish = await failure(finishBuild(operator, f.siteId, { build_id: staged.id, state: 'active', error_category: null }));
    expect(refusedFinish).toMatchObject({ status: 404 });
    expect(await rows(`SELECT state FROM builds WHERE id = ?`, staged.id)).toEqual([{ state: 'queued' }]);
    expect(await rows(`SELECT id FROM registry_audit WHERE action = 'build_run' AND site_id = ?`, f.siteId)).toHaveLength(0);
  });

  it('n3-audit-finish-build-fails-closed: a failed audit insert leaves the build queued — nothing moved, no row', async () => {
    const f = await fixture('n3-finish-fail');
    const operator = siteOperator(f.siteId);
    const { build } = await queueBuildOnce(operator, { site_id: f.siteId, project_id: f.projectId, kind: 'ingest', trigger: 'manual', mode: 'server' });
    await execute(`CREATE TRIGGER test_fail_audit BEFORE INSERT ON registry_audit BEGIN SELECT RAISE(ABORT, 'test audit failure'); END`);
    try {
      await failure(finishBuild(operator, f.siteId, { build_id: build.id, state: 'active', error_category: null }));
    } finally {
      await execute('DROP TRIGGER test_fail_audit');
    }
    expect(await rows(`SELECT state FROM builds WHERE id = ?`, build.id)).toEqual([{ state: 'queued' }]);
    expect(await rows(`SELECT id FROM registry_audit WHERE action = 'build_run' AND site_id = ?`, f.siteId)).toHaveLength(0);
  });
});
