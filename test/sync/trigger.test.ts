/**
 * N3 — the manual trigger (design v0.8 §6.4, §6.1; K12): the event first (one queued build per
 * project and kind — in flight, the second request is the 409 with that row), the site's
 * `project_trigger` and `build_queued` rows next — a failed audit insert refuses the ingest —
 * the pull last, and the completion event however it ended, so the next trigger runs again.
 * Runs under vitest's D1 and the Bun preload.
 */
import { afterEach, describe, expect, it } from 'vitest';

import { triggerProject } from '../../src/sync/tick';
import { listAudit } from '../../src/store/audit';
import { getPage } from '../../src/store/pages';
import { applyProjects, listProjects } from '../../src/store/projects';
import { failAuditInserts } from '../archive';
import { operator } from '../store/fixtures';
import { removeSyncSource, seedSyncSource } from './db';
import { fakeRegistry, paths, rejection } from './fake-registry';
import { doc, githubMock } from './github';
import { cfg } from './key';

const seeded: number[] = [];
afterEach(async () => {
  for (const id of seeded.splice(0)) await removeSyncSource(id);
});

const projectNamed = async (slug: string): Promise<number> => (await listProjects()).find((project) => project.slug === slug)!.id;

const rowsOf = async (action: string) => (await listAudit(operator(), 50)).filter((row) => row.action === action);

describe('N3 — the manual trigger (§6.4)', () => {
  it('n3-trigger-queues-then-ingests: the event, the site\'s two rows, then the pull with the released credential', async () => {
    await applyProjects(operator(), [{ slug: 'root', registry_id: 7 }]);
    const github = githubMock('t/trigger', [doc('docs/t.md', 1, 'Triggered')]);
    const fake = fakeRegistry({ credential: cfg, github: github.fetch });
    seeded.push(await seedSyncSource({ repo: 't/trigger', path_prefix: 'docs/' }));
    const triggersBefore = (await rowsOf('project_trigger')).length;
    const queuedBefore = (await rowsOf('build_queued')).length;

    const result = await triggerProject(operator(), 'root', { registry: fake.registry, fetchImpl: fake.fetch });

    expect(result).toMatchObject({ created: true, pulled: 1, errors: [] });
    expect(result.project.slug).toBe('root');
    // Queued by the event, `active` once the ingest ended and the site reported it.
    expect(result.build).toMatchObject({ id: 1, state: 'active' });
    // The event names the registry's project and the site's own mode; then the credential, then the end.
    expect(paths(fake)).toEqual([
      'POST /_strata/c/registry/sites/self/events',
      'GET /_strata/c/registry/sites/self/projects/7/credential',
      'POST /_strata/c/registry/sites/self/events',
    ]);
    expect(fake.calls[0].body).toEqual({ type: 'build_queued', project_id: 7, kind: 'ingest', trigger: 'manual', mode: 'server' });
    expect(fake.calls[2].body).toEqual({ type: 'build_finished', build_id: 1, state: 'active', error_category: null });
    // K12: the site's rows, under the operator, naming the build.
    const root = await projectNamed('root');
    expect(await rowsOf('project_trigger')).toHaveLength(triggersBefore + 1);
    expect(await rowsOf('build_queued')).toHaveLength(queuedBefore + 1);
    const queued = (await rowsOf('build_queued'))[0];
    expect(queued).toMatchObject({ actor_sub: 'operator', project_id: root, page_id: null });
    expect(JSON.parse(queued.detail_json ?? 'null')).toEqual({
      projectId: root,
      project: 'root',
      trigger: 'manual',
      buildId: 1,
      created: true,
    });
    expect((await getPage(operator(), '/t'))?.title).toBe('Triggered');
  });

  it('n3-trigger-in-flight-409: while a build of the project and kind is queued the second request is the 409 carrying that row — nothing pulled, nothing written', async () => {
    await applyProjects(operator(), [{ slug: 'root', registry_id: 7 }]);
    const github = githubMock('t/trigger-2', [doc('docs/t.md', 1)]);
    // A build the site has not yet reported: in flight.
    const fake = fakeRegistry({ credential: cfg, github: github.fetch, alreadyQueued: true });
    seeded.push(await seedSyncSource({ repo: 't/trigger-2', path_prefix: 'docs/' }));
    const before = (await listAudit(operator(), 50)).length;

    const refusal = await rejection(triggerProject(operator(), 'root', { registry: fake.registry, fetchImpl: fake.fetch }));

    expect(refusal).toMatchObject({ status: 409, build: { id: 1, state: 'queued' } });
    expect(paths(fake)).toEqual(['POST /_strata/c/registry/sites/self/events']);
    expect(github.counts.token).toBe(0);
    // A refused request records nothing on the site.
    expect((await listAudit(operator(), 50)).length).toBe(before);
  });

  it('n3-audit-trigger-fails-closed: a failed audit insert refuses the ingest — the event was sent, nothing was pulled', async () => {
    await applyProjects(operator(), [{ slug: 'root', registry_id: 7 }]);
    const github = githubMock('t/trigger-3', [doc('docs/never.md', 1)]);
    const fake = fakeRegistry({ credential: cfg, github: github.fetch });
    seeded.push(await seedSyncSource({ repo: 't/trigger-3', path_prefix: 'docs/' }));
    await failAuditInserts(true);
    try {
      await rejection(triggerProject(operator(), 'root', { registry: fake.registry, fetchImpl: fake.fetch }));
    } finally {
      await failAuditInserts(false);
    }
    expect(paths(fake)).toEqual(['POST /_strata/c/registry/sites/self/events', 'POST /_strata/c/registry/sites/self/events']);
    expect(github.counts.token).toBe(0);
    expect(await getPage(operator(), '/never')).toBeNull();
    // The refusal is the build's end: `failed`, so the next trigger is not held by it.
    expect(fake.calls[1].body).toEqual({ type: 'build_finished', build_id: 1, state: 'failed', error_category: 'audit_refused' });
  });

  it('n3-trigger-nothing-to-ingest: a project without a pull source (upload, WYSIWYG) queues its build, re-ingests nothing and ends it', async () => {
    await applyProjects(operator(), [{ slug: 'root', registry_id: 7 }, { slug: 'notes', registry_id: 8, source_kind: 'wysiwyg' }]);
    const fake = fakeRegistry({ credential: cfg, github: githubMock('t/none', []).fetch });

    const result = await triggerProject(operator(), 'notes', { registry: fake.registry, fetchImpl: fake.fetch });

    expect(result).toMatchObject({ created: true, pulled: 0, errors: [], build: { id: 1, state: 'active' } });
    expect(fake.calls[0].body).toMatchObject({ project_id: 8 });
    expect(paths(fake)).toEqual(['POST /_strata/c/registry/sites/self/events', 'POST /_strata/c/registry/sites/self/events']);
  });

  it('n3-trigger-refusals: an unknown project is the one 404, an unprojected one 409, no control plane 503 — and nothing is called', async () => {
    await applyProjects(operator(), [{ slug: 'root' }, { slug: 'bare', registry_id: 9 }]);
    const fake = fakeRegistry();
    expect(await rejection(triggerProject(operator(), 'missing', { registry: fake.registry }))).toMatchObject({ status: 404 });
    expect(await rejection(triggerProject(operator(), 'root', { registry: fake.registry }))).toMatchObject({ status: 409 });
    expect(await rejection(triggerProject(operator(), 'bare', { registry: null }))).toMatchObject({ status: 503 });
    expect(fake.calls).toHaveLength(0);
  });

  it('n3-trigger-repeats: a trigger after a finished one queues a new build and pulls again — the site reports how each ingest ended', async () => {
    await applyProjects(operator(), [{ slug: 'root', registry_id: 7 }]);
    const github = githubMock('t/trigger-again', [doc('docs/t.md', 1, 'Triggered')]);
    const fake = fakeRegistry({ credential: cfg, github: github.fetch });
    seeded.push(await seedSyncSource({ repo: 't/trigger-again', path_prefix: 'docs/' }));

    const first = await triggerProject(operator(), 'root', { registry: fake.registry, fetchImpl: fake.fetch });
    const second = await triggerProject(operator(), 'root', { registry: fake.registry, fetchImpl: fake.fetch });

    expect(first).toMatchObject({ created: true, pulled: 1, errors: [] });
    // The registry's row leaves `queued` for the design's terminal state (§4.2: `active`).
    expect(fake.state.builds[0]).toMatchObject({ id: 1, state: 'active' });
    expect(second).toMatchObject({ created: true, pulled: 1, errors: [] });
    expect(second.build.id).toBe(2);
    expect(github.counts.token).toBe(2);
    // Per trigger: the event, the credential, the end of its build.
    expect(paths(fake)).toEqual([
      'POST /_strata/c/registry/sites/self/events',
      'GET /_strata/c/registry/sites/self/projects/7/credential',
      'POST /_strata/c/registry/sites/self/events',
      'POST /_strata/c/registry/sites/self/events',
      'GET /_strata/c/registry/sites/self/projects/7/credential',
      'POST /_strata/c/registry/sites/self/events',
    ]);
    expect(fake.calls.filter((call) => call.path.endsWith('/events')).map((call) => call.body)).toEqual([
      { type: 'build_queued', project_id: 7, kind: 'ingest', trigger: 'manual', mode: 'server' },
      { type: 'build_finished', build_id: 1, state: 'active', error_category: null },
      { type: 'build_queued', project_id: 7, kind: 'ingest', trigger: 'manual', mode: 'server' },
      { type: 'build_finished', build_id: 2, state: 'active', error_category: null },
    ]);
  });

  it('n3-trigger-failure-retries: a trigger whose ingest failed leaves no queued build — the next one queues again and pulls', async () => {
    await applyProjects(operator(), [{ slug: 'root', registry_id: 7 }]);
    const github = githubMock('t/trigger-retry', [doc('docs/t.md', 1, 'Retried')]);
    const fake = fakeRegistry({ credential: cfg, github: github.fetch });
    seeded.push(await seedSyncSource({ repo: 't/trigger-retry', path_prefix: 'docs/' }));
    // The site's own audit insert fails: the ingest is refused before it pulls (K12).
    await failAuditInserts(true);
    try {
      await rejection(triggerProject(operator(), 'root', { registry: fake.registry, fetchImpl: fake.fetch }));
    } finally {
      await failAuditInserts(false);
    }
    // The refusal is reported: the registry's row is `failed`, not left `queued`.
    expect(fake.state.builds[0]).toMatchObject({ id: 1, state: 'failed' });

    const retry = await triggerProject(operator(), 'root', { registry: fake.registry, fetchImpl: fake.fetch });

    expect(retry).toMatchObject({ created: true, pulled: 1, errors: [] });
    expect(retry.build.id).toBe(2);
    expect((await getPage(operator(), '/t'))?.title).toBe('Retried');
  });
});
