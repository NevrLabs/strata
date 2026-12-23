/**
 * N3 — the manual trigger (design v0.8 §6.4, §6.1; K12): the event first (one queued build per
 * project and kind), the site's `project_trigger` and `build_queued` rows next — a failed audit
 * insert refuses the ingest — the pull last; a second request returns the existing row and
 * re-ingests nothing. Runs under vitest's D1 and the Bun preload.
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
    expect(result.build).toMatchObject({ id: 1, state: 'queued' });
    // The event names the registry's project and the site's own mode; then the credential, and nothing else.
    expect(paths(fake)).toEqual([
      'POST /_strata/c/registry/sites/self/events',
      'GET /_strata/c/registry/sites/self/projects/7/credential',
    ]);
    expect(fake.calls[0].body).toEqual({ type: 'build_queued', project_id: 7, kind: 'ingest', trigger: 'manual', mode: 'server' });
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

  it('n3-trigger-second-is-the-existing-row: a queued build of the project and kind makes the second request return it and re-ingest nothing', async () => {
    await applyProjects(operator(), [{ slug: 'root', registry_id: 7 }]);
    const github = githubMock('t/trigger-2', [doc('docs/t.md', 1)]);
    const fake = fakeRegistry({ credential: cfg, github: github.fetch, alreadyQueued: true });
    seeded.push(await seedSyncSource({ repo: 't/trigger-2', path_prefix: 'docs/' }));

    const result = await triggerProject(operator(), 'root', { registry: fake.registry, fetchImpl: fake.fetch });

    expect(result).toMatchObject({ created: false, pulled: 0, errors: [] });
    expect(result.build.id).toBe(1);
    expect(paths(fake)).toEqual(['POST /_strata/c/registry/sites/self/events']);
    expect(github.counts.token).toBe(0);
    // The site still records the request, as the row it returned.
    const queued = (await rowsOf('build_queued'))[0];
    expect(JSON.parse(queued.detail_json ?? 'null')).toMatchObject({ buildId: 1, created: false });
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
    expect(paths(fake)).toEqual(['POST /_strata/c/registry/sites/self/events']);
    expect(github.counts.token).toBe(0);
    expect(await getPage(operator(), '/never')).toBeNull();
  });

  it('n3-trigger-nothing-to-ingest: a project without a pull source (upload, WYSIWYG) queues its build and re-ingests nothing', async () => {
    await applyProjects(operator(), [{ slug: 'root', registry_id: 7 }, { slug: 'notes', registry_id: 8, source_kind: 'wysiwyg' }]);
    const fake = fakeRegistry({ credential: cfg, github: githubMock('t/none', []).fetch });

    const result = await triggerProject(operator(), 'notes', { registry: fake.registry, fetchImpl: fake.fetch });

    expect(result).toMatchObject({ created: true, pulled: 0, errors: [] });
    expect(fake.calls[0].body).toMatchObject({ project_id: 8 });
    expect(paths(fake)).toEqual(['POST /_strata/c/registry/sites/self/events']);
  });

  it('n3-trigger-refusals: an unknown project is the one 404, an unprojected one 409, no control plane 503 — and nothing is called', async () => {
    await applyProjects(operator(), [{ slug: 'root' }, { slug: 'bare', registry_id: 9 }]);
    const fake = fakeRegistry();
    expect(await rejection(triggerProject(operator(), 'missing', { registry: fake.registry }))).toMatchObject({ status: 404 });
    expect(await rejection(triggerProject(operator(), 'root', { registry: fake.registry }))).toMatchObject({ status: 409 });
    expect(await rejection(triggerProject(operator(), 'bare', { registry: null }))).toMatchObject({ status: 503 });
    expect(fake.calls).toHaveLength(0);
  });
});
