/**
 * R1 — the registry's builds store (design v0.8 §4.1, §4.3; O7): queueing
 * audits `build_queued`, `generation` is static-only (NULL for a server
 * build), the state moves are ordered conditional UPDATEs (a wrong state is
 * 409 with the row unchanged), and `log_tail` is bounded to 8,192 characters.
 */
import { describe, expect, it } from 'vitest';

import {
  LOG_TAIL_LIMIT,
  getBuild,
  listBuilds,
  markBuildActive,
  markBuildFailed,
  markBuildRunning,
  markBuildStaged,
  markBuildStale,
  markBuildSwitching,
  queueBuild,
  setBuildLogTail,
} from '../../src/store/registry/builds';
import { createSite } from '../../src/store/registry/sites';
import { RegistryError } from '../../src/store/registry/types';
import { admin, failure, rows } from './helpers';

async function site(slug: string): Promise<number> {
  const created = await createSite(admin, { slug, name: `Site ${slug}`, runtime: 'bun' });
  return created.id;
}

describe('registry builds store', () => {
  it('queueBuild audits build_queued; generation is kept for static and NULL for a server build', async () => {
    const siteId = await site('builds-queue');
    const staticBuild = await queueBuild(admin, {
      site_id: siteId,
      kind: 'site',
      trigger: 'push',
      mode: 'static',
      generation: 5,
    });
    expect(staticBuild.state).toBe('queued');
    expect(staticBuild.generation).toBe(5);
    const serverBuild = await queueBuild(admin, {
      site_id: siteId,
      kind: 'site',
      trigger: 'manual',
      mode: 'server',
      generation: 9,
    });
    expect(serverBuild.generation).toBeNull();

    const audits = await rows<{ actor_sub: string | null; detail_json: string | null }>(
      `SELECT actor_sub, detail_json FROM registry_audit WHERE action = 'build_queued' AND site_id = ?`,
      siteId,
    );
    expect(audits.length).toBe(2);
    expect(audits[0].actor_sub).toBe(admin.sub);
    expect(audits[0].detail_json ?? '').toContain('"mode":"static"');
  });

  it('F4: markBuildRunning batches a build_run audit row carrying the build id and trigger', async () => {
    const siteId = await site('builds-run-audit');
    const build = await queueBuild(admin, {
      site_id: siteId,
      kind: 'site',
      trigger: 'push',
      mode: 'server',
    });
    await markBuildRunning(admin, build.id);
    const audits = await rows<{
      actor_sub: string | null;
      site_id: number | null;
      detail_json: string | null;
    }>(
      `SELECT actor_sub, site_id, detail_json FROM registry_audit WHERE action = 'build_run' AND site_id = ?`,
      siteId,
    );
    expect(audits.length).toBe(1);
    expect(audits[0].actor_sub).toBe(admin.sub);
    expect(audits[0].detail_json ?? '').toContain(`"build_id":${build.id}`);
    expect(audits[0].detail_json ?? '').toContain('"trigger":"push"');
  });

  it('moves queued -> running -> staged -> switching -> active in order', async () => {
    const siteId = await site('builds-flow');
    const build = await queueBuild(admin, {
      site_id: siteId,
      kind: 'site',
      trigger: 'push',
      mode: 'static',
      generation: 1,
    });

    await markBuildRunning(admin, build.id);
    const running = await getBuild(admin, build.id);
    expect(running?.state).toBe('running');
    expect(running?.started_at).not.toBeNull();

    await markBuildStaged(admin, build.id);
    expect((await getBuild(admin, build.id))?.state).toBe('staged');
    await markBuildSwitching(admin, build.id);
    expect((await getBuild(admin, build.id))?.state).toBe('switching');
    await markBuildActive(admin, build.id);
    const active = await getBuild(admin, build.id);
    expect(active?.state).toBe('active');
    expect(active?.finished_at).not.toBeNull();
  });

  it('refuses a move from the wrong state with 409 and leaves the row unchanged', async () => {
    const siteId = await site('builds-wrong-state');
    const build = await queueBuild(admin, {
      site_id: siteId,
      kind: 'site',
      trigger: 'push',
      mode: 'server',
    });
    const error = await failure(markBuildStaged(admin, build.id));
    expect(error).toBeInstanceOf(RegistryError);
    expect((error as RegistryError).status).toBe(409);
    const unchanged = await getBuild(admin, build.id);
    expect(unchanged?.state).toBe('queued');
    expect(unchanged?.started_at).toBeNull();

    await markBuildRunning(admin, build.id);
    await markBuildStaged(admin, build.id);
    const switchError = await failure(markBuildActive(admin, build.id));
    expect((switchError as RegistryError).status).toBe(409);
    expect((await getBuild(admin, build.id))?.state).toBe('staged');
  });

  it('markBuildFailed records failed with an error category; markBuildStale moves a staged build to stale', async () => {
    const siteId = await site('builds-failed');
    const failed = await queueBuild(admin, {
      site_id: siteId,
      kind: 'site',
      trigger: 'pull',
      mode: 'server',
    });
    await markBuildRunning(admin, failed.id);
    await markBuildFailed(admin, failed.id, 'compile');
    const failedRow = await getBuild(admin, failed.id);
    expect(failedRow?.state).toBe('failed');
    expect(failedRow?.error_category).toBe('compile');
    expect(failedRow?.finished_at).not.toBeNull();

    const stale = await queueBuild(admin, {
      site_id: siteId,
      kind: 'site',
      trigger: 'pull',
      mode: 'static',
      generation: 3,
    });
    await markBuildRunning(admin, stale.id);
    await markBuildStaged(admin, stale.id);
    await markBuildStale(admin, stale.id);
    const staleRow = await getBuild(admin, stale.id);
    expect(staleRow?.state).toBe('stale');
    expect(staleRow?.finished_at).not.toBeNull();

    const wrong = await failure(markBuildStale(admin, failed.id));
    expect((wrong as RegistryError).status).toBe(409);
  });

  it('setBuildLogTail keeps the last 8,192 characters and sets error_category', async () => {
    const siteId = await site('builds-log');
    const build = await queueBuild(admin, {
      site_id: siteId,
      kind: 'site',
      trigger: 'push',
      mode: 'static',
      generation: 1,
    });
    const long = '0123456789'.repeat(1000);
    expect(long.length).toBe(10000);
    await setBuildLogTail(admin, build.id, long, 'timeout');
    const row = await getBuild(admin, build.id);
    expect(LOG_TAIL_LIMIT).toBe(8192);
    expect(row?.log_tail?.length).toBe(8192);
    expect(row?.log_tail).toBe(long.slice(-8192));
    expect(row?.error_category).toBe('timeout');

    const missing = await failure(setBuildLogTail(admin, 999999, 'tail'));
    expect((missing as RegistryError).status).toBe(404);
  });

  it('listBuilds filters by site and optionally by state', async () => {
    const siteId = await site('builds-list');
    const queued = await queueBuild(admin, {
      site_id: siteId,
      kind: 'ingest',
      trigger: 'push',
      mode: 'server',
    });
    const running = await queueBuild(admin, {
      site_id: siteId,
      kind: 'site',
      trigger: 'push',
      mode: 'server',
    });
    await markBuildRunning(admin, running.id);

    const all = await listBuilds(admin, siteId);
    expect(all.map((row) => row.id)).toEqual([queued.id, running.id]);
    const onlyQueued = await listBuilds(admin, siteId, 'queued');
    expect(onlyQueued.map((row) => row.id)).toEqual([queued.id]);
  });
});
