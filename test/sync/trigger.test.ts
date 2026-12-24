/**
 * N3 — the manual trigger (design v0.8 §6.4, §6.1; K12): the event first (one queued build per
 * project and kind — in flight, the second request is the 409 with that row), the site's
 * `project_trigger` and `build_queued` rows next — a failed audit insert refuses the ingest —
 * the pull last, and the completion event however it ended, so the next trigger runs again.
 * Runs under vitest's D1 and the Bun preload.
 */
import { afterEach, describe, expect, it } from 'vitest';

import { MAX_FETCHES } from '../../src/sync/github';
import { triggerProject } from '../../src/sync/tick';
import { listAudit } from '../../src/store/audit';
import { getPage } from '../../src/store/pages';
import { applyProjects, listProjects } from '../../src/store/projects';
import { exec, failAuditInserts, setPause } from '../archive';
import { operator } from '../store/fixtures';
import { readSyncSource, removeSyncSource, seedSyncSource } from './db';
import { fakeRegistry, paths, rejection, type FakeRegistry } from './fake-registry';
import { doc, githubMock } from './github';
import { cfg } from './key';

const seeded: number[] = [];
afterEach(async () => {
  for (const id of seeded.splice(0)) await removeSyncSource(id);
});

const projectNamed = async (slug: string): Promise<number> => (await listProjects()).find((project) => project.slug === slug)!.id;

const rowsOf = async (action: string) => (await listAudit(operator(), 50)).filter((row) => row.action === action);

/** The completion events the site sent, from call `from` on. */
const finished = (fake: FakeRegistry, from = 0): unknown[] =>
  fake.calls
    .slice(from)
    .map((call) => call.body)
    .filter((body) => (body as { type?: string } | undefined)?.type === 'build_finished');

/** A root project with one pull source over one page, and the fake registry in front of it. */
const rootSource = async (repo: string, options: Parameters<typeof fakeRegistry>[0] = {}) => {
  await applyProjects(operator(), [{ slug: 'root', registry_id: 7 }]);
  const github = githubMock(repo, [doc('docs/t.md', 1, 'Recovered')]);
  const fake = fakeRegistry({ credential: cfg, github: github.fetch, ...options });
  seeded.push(await seedSyncSource({ repo, path_prefix: 'docs/' }));
  const trigger = () => triggerProject(operator(), 'root', { registry: fake.registry, fetchImpl: fake.fetch });
  return { github, fake, trigger };
};

/** R3-1 (a): the registry commits `build_queued` and the answer never arrives. */
const lostQueueAnswer = async (repo: string, drop: 'network' | 503, firstBuildId: number): Promise<void> => {
  const { github, fake, trigger } = await rootSource(repo, { firstBuildId });
  fake.state.dropQueueAnswer = drop;

  await rejection(trigger());

  // The committed row is ended, once; nothing was pulled.
  expect(fake.state.builds).toHaveLength(1);
  expect(fake.state.builds[0]).toMatchObject({ id: firstBuildId, state: 'failed', error_category: 'trigger_failed' });
  expect(finished(fake)).toEqual([{ type: 'build_finished', build_id: firstBuildId, state: 'failed', error_category: 'trigger_failed' }]);
  expect(github.counts.token).toBe(0);
  expect(await trigger()).toMatchObject({ created: true, pulled: 1, errors: [], build: { id: firstBuildId + 1, state: 'active' } });
};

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

  it('n3-trigger-mark-fails: a markSourceRun failure after queueing ends the build failed — the next trigger succeeds', async () => {
    await applyProjects(operator(), [{ slug: 'root', registry_id: 7 }]);
    const github = githubMock('t/trigger-mark', [doc('docs/t.md', 1, 'Marked')]);
    const fake = fakeRegistry({ credential: cfg, github: github.fetch });
    seeded.push(await seedSyncSource({ repo: 't/trigger-mark', path_prefix: 'docs/' }));
    await exec(
      `CREATE TRIGGER test_fail_mark BEFORE UPDATE ON sync_sources WHEN NEW.last_run_seq IS NOT OLD.last_run_seq BEGIN SELECT RAISE(ABORT, 'test mark failure'); END`,
    );
    try {
      await rejection(triggerProject(operator(), 'root', { registry: fake.registry, fetchImpl: fake.fetch }));
    } finally {
      await exec('DROP TRIGGER IF EXISTS test_fail_mark');
    }

    expect(fake.state.builds[0]).toMatchObject({ id: 1, state: 'failed', error_category: 'trigger_failed' });

    const retry = await triggerProject(operator(), 'root', { registry: fake.registry, fetchImpl: fake.fetch });
    expect(retry).toMatchObject({ created: true, pulled: 1, errors: [], build: { id: 2, state: 'active' } });
  });

  it('n3-trigger-completion-503: a completion event that answers 503 still ends the build failed — the next trigger succeeds', async () => {
    await applyProjects(operator(), [{ slug: 'root', registry_id: 7 }]);
    const github = githubMock('t/trigger-503', [doc('docs/t.md', 1, 'Completion')]);
    const fake = fakeRegistry({ credential: cfg, github: github.fetch, finishFailures: 1 });
    seeded.push(await seedSyncSource({ repo: 't/trigger-503', path_prefix: 'docs/' }));

    await rejection(triggerProject(operator(), 'root', { registry: fake.registry, fetchImpl: fake.fetch }));

    expect(fake.state.builds[0]).toMatchObject({ id: 1, state: 'failed', error_category: 'completion_failed' });

    const retry = await triggerProject(operator(), 'root', { registry: fake.registry, fetchImpl: fake.fetch });
    expect(retry).toMatchObject({ created: true, pulled: 1, errors: [], build: { id: 2, state: 'active' } });
  });

  it('n3-trigger-ingest-audit-refused: an audit refusal inside the ingest is reported as audit_refused, not pull_failed', async () => {
    await applyProjects(operator(), [{ slug: 'root', registry_id: 7 }]);
    const github = githubMock('t/trigger-audit', [doc('docs/t.md', 1, 'Audited')]);
    const fake = fakeRegistry({ credential: cfg, github: github.fetch });
    seeded.push(await seedSyncSource({ repo: 't/trigger-audit', path_prefix: 'docs/' }));
    await exec(
      `CREATE TRIGGER test_fail_ingest_audit BEFORE INSERT ON audit WHEN NEW.action NOT IN ('project_trigger', 'build_queued') BEGIN SELECT RAISE(ABORT, 'ingest audit failure'); END`,
    );
    try {
      const result = await triggerProject(operator(), 'root', { registry: fake.registry, fetchImpl: fake.fetch });
      expect(result.build).toMatchObject({ state: 'failed', error_category: 'audit_refused' });
      expect(fake.calls.at(-1)?.body).toEqual({ type: 'build_finished', build_id: 1, state: 'failed', error_category: 'audit_refused' });
      expect(await getPage(operator(), '/t')).toBeNull();
    } finally {
      await exec('DROP TRIGGER IF EXISTS test_fail_ingest_audit');
    }
  });

  it('n3-trigger-queue-answer-lost: the connection drops after build_queued committed — the site ends that build, and the next trigger runs', async () => {
    await lostQueueAnswer('t/trigger-lost', 'network', 201);
  });

  it('n3-trigger-queue-answer-503: a 503 after build_queued committed — the site ends that build, and the next trigger runs', async () => {
    await lostQueueAnswer('t/trigger-lost-503', 503, 301);
  });

  it('n3-trigger-lost-answer-other-in-flight: a lost answer never ends the build another trigger here was answered and is still running', async () => {
    // The first trigger records its build, and both of its completion events fail: still `queued`.
    const { fake, trigger } = await rootSource('t/trigger-other', { firstBuildId: 401, finishFailures: 2 });
    await rejection(trigger());
    expect(fake.state.builds[0]).toMatchObject({ id: 401, state: 'queued' });
    const before = fake.calls.length;
    fake.state.dropQueueAnswer = 'network';

    await rejection(trigger());

    expect(finished(fake, before)).toEqual([]);
    expect(fake.state.builds).toHaveLength(1);
    expect(fake.state.builds[0]).toMatchObject({ id: 401, state: 'queued' });
  });

  it('n3-trigger-stale-queued: a queued build whose completion was lost twice is ended stale_queued past the deadline, and the trigger runs', async () => {
    const { fake, trigger } = await rootSource('t/trigger-stale', { firstBuildId: 501, finishFailures: 2 });
    await rejection(trigger());
    expect(fake.state.builds[0]).toMatchObject({ id: 501, state: 'queued' });
    fake.state.builds[0].created_at = '2000-01-01 00:00:00';

    const result = await trigger();

    expect(result).toMatchObject({ created: true, pulled: 1, errors: [], build: { id: 502, state: 'active' } });
    expect(fake.state.builds[0]).toMatchObject({ id: 501, state: 'failed', error_category: 'stale_queued' });
  });

  it('n3-trigger-paused-write-not-audit-refused: a write refused by the pause, with the audit table healthy, is pull_failed', async () => {
    const { fake, trigger } = await rootSource('t/trigger-paused');
    await setPause('n3-pause-build');
    try {
      await rejection(trigger());
    } finally {
      await setPause(null);
    }
    expect(finished(fake)).toEqual([{ type: 'build_finished', build_id: 1, state: 'failed', error_category: 'pull_failed' }]);
  });

  it('n3-trigger-page-failure-not-audit-refused: a failing page update, with the audit table healthy, is pull_failed', async () => {
    const { fake, trigger } = await rootSource('t/trigger-page');
    await exec(`CREATE TRIGGER test_fail_page BEFORE UPDATE ON pages BEGIN SELECT RAISE(ABORT, 'test page failure'); END`);
    try {
      const result = await trigger();
      expect(result.build).toMatchObject({ state: 'failed', error_category: 'pull_failed' });
      expect(finished(fake)).toEqual([{ type: 'build_finished', build_id: 1, state: 'failed', error_category: 'pull_failed' }]);
    } finally {
      await exec('DROP TRIGGER IF EXISTS test_fail_page');
    }
  });

  it('n3-trigger-archive-audit-refused: a refused audit row of an archive is audit_refused', async () => {
    const { github, trigger } = await rootSource('t/trigger-archive');
    expect((await trigger()).build).toMatchObject({ state: 'active' });
    github.setFiles([]);
    github.setHeadSha('head-sha-2');
    await exec(`CREATE TRIGGER test_fail_archive_audit BEFORE INSERT ON audit WHEN NEW.action = 'sync_archive' BEGIN SELECT RAISE(ABORT, 'archive refused'); END`);
    try {
      expect((await trigger()).build).toMatchObject({ state: 'failed', error_category: 'audit_refused' });
      // Refused with its row: the page stays (K12).
      expect((await getPage(operator(), '/t'))?.title).toBe('Recovered');
    } finally {
      await exec('DROP TRIGGER IF EXISTS test_fail_archive_audit');
    }
  });

  it('n3-trigger-paused-level-audit-not-audit-refused: a probe refused for another reason than the batch is not evidence', async () => {
    const { fake, trigger } = await rootSource('t/trigger-probe');
    // The batch fails on the pause; the rows tried alone would fail on the level-change trigger.
    await exec(`CREATE TRIGGER test_fail_level_audit BEFORE INSERT ON audit WHEN NEW.action = 'sync_level_change' BEGIN SELECT RAISE(ABORT, 'level audit refused'); END`);
    await setPause('n3-pause-probe');
    try {
      await rejection(trigger());
    } finally {
      await setPause(null);
      await exec('DROP TRIGGER IF EXISTS test_fail_level_audit');
    }
    expect(finished(fake)).toEqual([{ type: 'build_finished', build_id: 1, state: 'failed', error_category: 'pull_failed' }]);
  });

  it('n3-trigger-deadline: the manual pull ends at its deadline, so no live ingest reaches the stale age', async () => {
    const { fake } = await rootSource('t/trigger-hung');
    // The registry answers; GitHub never does — unless its signal aborts, or already has, as the real fetch.
    const fetchImpl: typeof fetch = (input, init) => {
      if (init?.signal?.aborted) return Promise.reject(init.signal.reason);
      return new URL(input instanceof Request ? input.url : String(input)).origin === fake.registry.url
        ? fake.fetch(input, init)
        : new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject((init!.signal as AbortSignal).reason)));
    };
    const options = { registry: fake.registry, fetchImpl, deadlineMs: 200 };

    const outcome = await Promise.race([
      triggerProject(operator(), 'root', options),
      new Promise((resolve) => setTimeout(() => resolve('hung'), 3_000)),
    ]);

    expect(outcome).toMatchObject({ pulled: 0, build: { state: 'failed', error_category: 'pull_failed' } });
  }, 10_000);

  it('n3-trigger-deadline-spares-unstarted: a source the deadline never let start keeps its turn, and the build is not active', async () => {
    const { fake } = await rootSource('t/trigger-slow');
    const waiting = await seedSyncSource({ repo: 't/trigger-waiting', path_prefix: 'docs/' });
    const third = await seedSyncSource({ repo: 't/trigger-third', path_prefix: 'docs/' });
    seeded.push(waiting, third);
    // The first source's last answer arrives after the deadline, so it ends with nothing left to fetch.
    const fetchImpl: typeof fetch = async (input, init) => {
      if (init?.signal?.aborted) throw init.signal.reason;
      const response = await fake.fetch(input, init);
      if ((input instanceof Request ? input.url : String(input)).includes('/git/blobs/')) {
        await new Promise((resolve) => setTimeout(resolve, 1_500));
      }
      return response;
    };

    const result = await triggerProject(operator(), 'root', { registry: fake.registry, fetchImpl, deadlineMs: 1_000 });

    expect((await readSyncSource(seeded[0]))!.last_run_seq).toBe(1);
    expect((await readSyncSource(waiting))!.last_run_seq).toBe(0);
    expect((await readSyncSource(third))!.last_run_seq).toBe(0);
    expect(result.errors).toEqual(['t/trigger-waiting: not started, the deadline passed', 't/trigger-third: not started, the deadline passed']);
    expect(result).toMatchObject({ pulled: 1, build: { state: 'failed', error_category: 'pull_failed' } });
  }, 10_000);

  it('n3-trigger-budget-spares-unstarted: a source the spent fetch budget never let start keeps its turn, gets no credential, and the build is not active', async () => {
    await applyProjects(operator(), [{ slug: 'root', registry_id: 7 }]);
    // More files than one budget reads: the first source ends capped, with every fetch spent.
    const files = Array.from({ length: 60 }, (_, index) => doc(`docs/big-${String(index).padStart(2, '0')}.md`, 1));
    const github = githubMock('t/trigger-big', files);
    const fake = fakeRegistry({ credential: cfg, github: github.fetch });
    const big = await seedSyncSource({ repo: 't/trigger-big', path_prefix: 'docs/' });
    const behind = await seedSyncSource({ repo: 't/trigger-behind', path_prefix: 'docs/' });
    const last = await seedSyncSource({ repo: 't/trigger-last', path_prefix: 'docs/' });
    seeded.push(big, behind, last);

    const result = await triggerProject(operator(), 'root', { registry: fake.registry, fetchImpl: fake.fetch });

    // The token, the ref, the tree and then blobs: all of `MAX_FETCHES`.
    expect(github.counts.blob).toBe(MAX_FETCHES - 3);
    expect((await readSyncSource(big))!.last_run_seq).toBe(1);
    expect((await readSyncSource(behind))!.last_run_seq).toBe(0);
    expect((await readSyncSource(last))!.last_run_seq).toBe(0);
    expect(fake.calls.filter((call) => call.path.endsWith('/credential'))).toHaveLength(1);
    expect(result.errors).toEqual(['t/trigger-behind: not started, too little of the fetch budget was left', 't/trigger-last: not started, too little of the fetch budget was left']);
    expect(result).toMatchObject({ pulled: 1, build: { state: 'failed', error_category: 'pull_failed' } });
  });

  it('n3-trigger-budget-too-low-spares-next: two fetches left do not fund a pull — the next source is not started, gets no credential and keeps its turn', async () => {
    await applyProjects(operator(), [{ slug: 'root', registry_id: 7 }]);
    // The token, the ref, the tree and 40 blobs: two of `MAX_FETCHES` left, one short of a pull.
    const files = Array.from({ length: MAX_FETCHES - 5 }, (_, index) => doc(`docs/two-${String(index).padStart(2, '0')}.md`, 1));
    const github = githubMock('t/trigger-two-left', files);
    const fake = fakeRegistry({ credential: cfg, github: github.fetch });
    const first = await seedSyncSource({ repo: 't/trigger-two-left', path_prefix: 'docs/' });
    const behind = await seedSyncSource({ repo: 't/trigger-two-behind', path_prefix: 'docs/' });
    seeded.push(first, behind);

    const result = await triggerProject(operator(), 'root', { registry: fake.registry, fetchImpl: fake.fetch });

    expect(github.counts.blob).toBe(MAX_FETCHES - 5);
    expect((await readSyncSource(first))!.last_run_seq).toBe(1);
    expect((await readSyncSource(behind))!.last_run_seq).toBe(0);
    expect(fake.calls.filter((call) => call.path.endsWith('/credential'))).toHaveLength(1);
    expect(result.errors).toEqual(['t/trigger-two-behind: not started, too little of the fetch budget was left']);
    expect(result).toMatchObject({ pulled: 1, build: { state: 'failed', error_category: 'pull_failed' } });
  });
});
