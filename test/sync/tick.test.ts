/**
 * N3 — the tick (design v0.8 §6.3, §6.1; L2, K12, K14, K15): the site lease keeps two runtimes
 * from ticking one site, the credential comes from the registry and is the reconcile's config,
 * one fetch budget still covers every source, and a pulled file that names another project is
 * still a `sync_conflict` (K14, L10). Runs under vitest's D1 and the Bun preload.
 */
import { afterEach, describe, expect, it } from 'vitest';

import { startTick } from '../../src/bun/tick';
import { MAX_FETCHES } from '../../src/sync/github';
import { TICK_LEASE_SECONDS, tick } from '../../src/sync/tick';
import { audit, listAudit } from '../../src/store/audit';
import { getPage } from '../../src/store/pages';
import { applyProjects } from '../../src/store/projects';
import { ageAuditRows, firstRow } from '../archive';
import { operator } from '../store/fixtures';
import { readSyncSource, removeSyncSource, seedSyncSource } from './db';
import { fakeRegistry, paths, REGISTRY_ORIGIN } from './fake-registry';
import { doc, githubMock, type MockFile } from './github';
import { cfg } from './key';

/** Long before any window a test sets. */
const OLD = '2000-01-01 00:00:00';
/** The rows of one action still in the audit table. */
const rowsLeft = async (action: string): Promise<number> =>
  (await firstRow<{ n: number }>('SELECT count(*) AS n FROM audit WHERE action = ?', action))!.n;
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** The sources each case seeds, removed afterwards: the tick lists every source. */
const seeded: number[] = [];
afterEach(async () => {
  for (const id of seeded.splice(0)) await removeSyncSource(id);
});

const seed = async (repo: string, branch = 'main'): Promise<number> => {
  const id = await seedSyncSource({ repo, branch, path_prefix: 'docs/' });
  seeded.push(id);
  return id;
};

const treeOf = (dir: string, name: string, length: number): MockFile[] =>
  Array.from({ length }, (_, index) => doc(`${dir}/${name}-${String(index).padStart(3, '0')}.md`, 1));

describe('N3 — the tick (§6.3)', () => {
  it('n3-tick-two-ticks-one-site: the lease admits one of two ticks on a site; the other skips and pulls nothing', async () => {
    await applyProjects(operator(), [{ slug: 'root', registry_id: 7 }]);
    const github = githubMock('t/lease', [doc('docs/a.md', 1)]);
    const fake = fakeRegistry({ credential: cfg, github: github.fetch });
    await seed('t/lease');

    const both = await Promise.all([
      tick({ registry: fake.registry, fetchImpl: fake.fetch }),
      tick({ registry: fake.registry, fetchImpl: fake.fetch }),
    ]);

    expect(both.map((report) => report.lease).sort()).toEqual(['held', 'taken']);
    expect(both.reduce((total, report) => total + report.pulled, 0)).toBe(1);
    // One credential released, one token exchanged, one release: the second tick touched nothing.
    expect(fake.calls.filter((call) => call.path.endsWith('/credential'))).toHaveLength(1);
    expect(github.counts.token).toBe(1);
    expect(fake.state.released).toBe(1);
    // The take asks for the tick's TTL; the release names the holder and the epoch it took.
    const takes = fake.calls.filter((call) => call.method === 'POST' && call.path.endsWith('/lease'));
    expect(takes).toHaveLength(2);
    expect(takes[0].body).toEqual({ holder: expect.stringMatching(/^tick-site-/), ttl: TICK_LEASE_SECONDS });
    const release = fake.calls.find((call) => call.method === 'DELETE');
    expect(release?.body).toEqual({ holder: expect.any(String), epoch: 1 });
    expect((await readSyncSource(seeded[0]))!.last_applied_sha).toBe('head-sha');
  });

  it('n3-tick-credential-from-registry: the released credential is the sync config — the installation id the registry named, held for the tick only', async () => {
    await applyProjects(operator(), [{ slug: 'root', registry_id: 7 }]);
    const github = githubMock('t/credential', [doc('docs/b.md', 1, 'Released')]);
    const fake = fakeRegistry({ credential: { ...cfg, installationId: '424242' }, github: github.fetch });
    const id = await seed('t/credential');

    const report = await tick({ registry: fake.registry, fetchImpl: fake.fetch });

    expect(report).toEqual({ retention: null, lease: 'taken', sources: 1, pulled: 1, errors: [] });
    expect(paths(fake)).toEqual([
      'POST /_strata/c/registry/sites/self/lease',
      'GET /_strata/c/registry/sites/self/projects/7/credential',
      'DELETE /_strata/c/registry/sites/self/lease',
    ]);
    // The token exchange names the released installation, and the pull landed.
    expect(github.requests[0].path).toBe('/app/installations/424242/access_tokens');
    expect((await getPage(operator(), '/b'))?.title).toBe('Released');
    // Nothing of the credential is stored at the site.
    expect(JSON.stringify(await readSyncSource(id))).not.toContain(cfg.privateKey);
    expect(JSON.stringify(await readSyncSource(id))).not.toContain('424242');
  });

  it('n3-tick-no-registry-id: a source whose project is not projected is skipped and recorded; the lease is still released', async () => {
    await applyProjects(operator(), [{ slug: 'root' }]);
    const github = githubMock('t/skip', [doc('docs/c.md', 1)]);
    const fake = fakeRegistry({ github: github.fetch });
    const id = await seed('t/skip');

    const report = await tick({ registry: fake.registry, fetchImpl: fake.fetch });

    expect(report).toMatchObject({ lease: 'taken', sources: 1, pulled: 0 });
    expect(report.errors).toEqual([expect.stringMatching(/no registry id/)]);
    expect(fake.calls.some((call) => call.path.includes('/credential'))).toBe(false);
    expect(github.counts.token).toBe(0);
    expect(fake.state.released).toBe(1);
    // It had its turn all the same, so it cannot starve the others (§6, R2-P4 N3).
    expect((await readSyncSource(id))!.last_run_seq).toBe(1);
  });

  it('n3-tick-held-lease: a held lease skips the pull — one registry request, nothing read, nothing released — but not the retention (L6: no lease)', async () => {
    await applyProjects(operator(), [{ slug: 'root', registry_id: 7 }]);
    const github = githubMock('t/held', [doc('docs/d.md', 1)]);
    const fake = fakeRegistry({ credential: cfg, github: github.fetch, held: true });
    await seed('t/held');
    await audit(operator(), { action: 'tick-old-held' });
    await ageAuditRows('tick-old-held', OLD);

    const report = await tick({ registry: fake.registry, fetchImpl: fake.fetch, retentionDays: 30 });

    expect(report).toEqual({ retention: { days: 30, deleted: 1 }, lease: 'held', sources: 0, pulled: 0, errors: [] });
    expect(paths(fake)).toEqual(['POST /_strata/c/registry/sites/self/lease']);
    expect(github.counts.token).toBe(0);
    expect(await rowsLeft('tick-old-held')).toBe(0);
  });

  it('n3-tick-no-registry: without a control plane the tick calls nowhere and pulls nothing, and still runs the retention when it is set (L6: no host call, no lease)', async () => {
    await audit(operator(), { action: 'tick-old-none' });
    await ageAuditRows('tick-old-none', OLD);
    let called = 0;
    const fetchImpl: typeof fetch = async () => {
      called += 1;
      return new Response('{}');
    };
    expect(await tick({ registry: null, fetchImpl, retentionDays: 30 })).toEqual({
      retention: { days: 30, deleted: 1 },
      lease: 'no-registry',
      sources: 0,
      pulled: 0,
      errors: [],
    });
    expect(called).toBe(0);
    expect(await rowsLeft('tick-old-none')).toBe(0);
  });

  it('n3-tick-deadline: a GitHub fetch that never answers ends the tick at its deadline — the source is recorded, nothing hangs', async () => {
    await applyProjects(operator(), [{ slug: 'root', registry_id: 7 }]);
    const fake = fakeRegistry({ credential: cfg });
    // The registry answers; GitHub never does — unless its signal aborts, as the real fetch.
    const fetchImpl: typeof fetch = (input, init) =>
      new URL(input instanceof Request ? input.url : String(input)).origin === REGISTRY_ORIGIN
        ? fake.fetch(input, init)
        : new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject((init!.signal as AbortSignal).reason)));
    await seed('t/deadline');
    const started = Date.now();

    const outcome = await Promise.race([
      tick({ registry: fake.registry, fetchImpl, deadlineMs: 200 }).then(
        (report) => report,
        (error: Error) => error,
      ),
      wait(3_000).then(() => 'hung'),
    ]);

    expect(outcome).not.toBe('hung');
    expect(Date.now() - started).toBeLessThan(3_000);
    expect(outcome).toMatchObject({ lease: 'taken', sources: 1, pulled: 0, errors: [expect.stringMatching(/deadline/)] });
  }, 10_000);

  it('n3-tick-deadline-spares-unstarted: a source the aborted tick never started keeps its turn (§6, R2-P4 N3)', async () => {
    await applyProjects(operator(), [{ slug: 'root', registry_id: 7 }]);
    const fake = fakeRegistry({ credential: cfg });
    // As the real fetch: a signal that has already aborted rejects at once.
    const fetchImpl: typeof fetch = (input, init) => {
      if (init?.signal?.aborted) return Promise.reject(init.signal.reason);
      return new URL(input instanceof Request ? input.url : String(input)).origin === REGISTRY_ORIGIN
        ? fake.fetch(input, init)
        : new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject((init!.signal as AbortSignal).reason)));
    };
    const slow = await seed('t/slow');
    const waiting = await seed('t/waiting');
    const third = await seed('t/third');
    // What an operator reads: the Workers cron discards the report.
    const logged: unknown[] = [];
    const log = console.error;
    console.error = (line: unknown) => {
      logged.push(line);
    };

    let report;
    try {
      report = await tick({ registry: fake.registry, fetchImpl, deadlineMs: 200 });
    } finally {
      console.error = log;
    }

    expect((await readSyncSource(slow))!.last_run_seq).toBe(1);
    expect((await readSyncSource(waiting))!.last_run_seq).toBe(0);
    expect((await readSyncSource(third))!.last_run_seq).toBe(0);
    const unstarted = ['t/waiting: not started, the deadline passed', 't/third: not started, the deadline passed'];
    expect(report.errors).toEqual([expect.stringMatching(/^t\/slow: the tick deadline passed/), ...unstarted]);
    expect(logged).toEqual(expect.arrayContaining(unstarted));
  }, 10_000);

  it('n3-tick-budget-too-low-spares-next: two fetches left do not fund a pull — the next source is not started, gets no credential and keeps its turn', async () => {
    await applyProjects(operator(), [{ slug: 'root', registry_id: 7 }]);
    // The token, the ref, the tree and 40 blobs: two of `MAX_FETCHES` left, one short of a pull.
    const github = githubMock('t/two-left', treeOf('docs', 'two', MAX_FETCHES - 5));
    const fake = fakeRegistry({ credential: cfg, github: github.fetch });
    const first = await seed('t/two-left');
    const behind = await seed('t/two-behind');

    const report = await tick({ registry: fake.registry, fetchImpl: fake.fetch });

    expect(github.counts.blob).toBe(MAX_FETCHES - 5);
    expect((await readSyncSource(first))!.last_run_seq).toBe(1);
    expect((await readSyncSource(behind))!.last_run_seq).toBe(0);
    expect(fake.calls.filter((call) => call.path.endsWith('/credential'))).toHaveLength(1);
    expect(report).toMatchObject({ pulled: 1, errors: ['t/two-behind: not started, too little of the fetch budget was left'] });
  });

  it('n3-tick-stopped-names-unstarted: a stopped tick says so for each source it never started, and they keep their turn', async () => {
    await applyProjects(operator(), [{ slug: 'root', registry_id: 7 }]);
    const fake = fakeRegistry({ credential: cfg });
    const controller = new AbortController();
    // The stop lands while the first source is on its first GitHub fetch: no deadline is involved.
    const fetchImpl: typeof fetch = (input, init) => {
      if (init?.signal?.aborted) return Promise.reject(init.signal.reason);
      if (new URL(input instanceof Request ? input.url : String(input)).origin === REGISTRY_ORIGIN) return fake.fetch(input, init);
      controller.abort();
      return Promise.reject(controller.signal.reason);
    };
    const first = await seed('t/stop-first');
    const second = await seed('t/stop-second');
    const third = await seed('t/stop-third');

    const report = await tick({ registry: fake.registry, fetchImpl, signal: controller.signal });

    expect((await readSyncSource(first))!.last_run_seq).toBe(1);
    expect((await readSyncSource(second))!.last_run_seq).toBe(0);
    expect((await readSyncSource(third))!.last_run_seq).toBe(0);
    expect(report.errors).toEqual([
      't/stop-first: the tick was stopped',
      't/stop-second: not started, the tick was stopped',
      't/stop-third: not started, the tick was stopped',
    ]);
  });

  it('n3-tick-aborted-releases-lease: a stopped tick still releases its lease', async () => {
    await applyProjects(operator(), [{ slug: 'root', registry_id: 7 }]);
    const fake = fakeRegistry({ credential: cfg });
    const controller = new AbortController();
    const fetchImpl: typeof fetch = (input, init) => {
      if (init?.signal?.aborted) return Promise.reject(init.signal.reason);
      if (new URL(input instanceof Request ? input.url : String(input)).origin === REGISTRY_ORIGIN) return fake.fetch(input, init);
      controller.abort();
      return Promise.reject(controller.signal.reason);
    };
    await seed('t/stopped');

    const report = await tick({ registry: fake.registry, fetchImpl, signal: controller.signal });

    expect(report).toMatchObject({ lease: 'taken', pulled: 0 });
    expect(report.errors).toEqual([expect.stringMatching(/stopped/)]);
    expect(fake.state.released).toBe(1);
  });

  it('n3-timer-stop-release-hung: stop() returns inside the shutdown window while the lease release never answers', async () => {
    await applyProjects(operator(), [{ slug: 'root', registry_id: 7 }]);
    const fake = fakeRegistry();
    let releasing: () => void = () => {};
    const release = new Promise<void>((resolve) => {
      releasing = () => resolve();
    });
    // The take is answered; the release never is — unless its signal aborts, as the real fetch.
    const fetchImpl: typeof fetch = (input, init) => {
      if (init?.method !== 'DELETE') return fake.fetch(input, init);
      releasing();
      return new Promise((_resolve, reject) => init.signal?.addEventListener('abort', () => reject((init.signal as AbortSignal).reason)));
    };
    const timer = startTick({ intervalMs: 5, run: (signal) => tick({ runtime: 'bun', registry: fake.registry, fetchImpl, signal }) });
    await release;

    // The Bun server's probe allows five seconds.
    const outcome = await Promise.race([timer.stop().then(() => 'stopped'), wait(4_000).then(() => 'hung')]);

    expect(outcome).toBe('stopped');
  }, 15_000);

  it('n3-tick-one-budget: every source of a tick shares one fetch budget, as the cron always kept (§6)', async () => {
    await applyProjects(operator(), [{ slug: 'root', registry_id: 7 }]);
    const github = githubMock('t/budget', [...treeOf('docs', 'big', 120), ...treeOf('docs', 'small', 3)]);
    const fake = fakeRegistry({ credential: cfg, github: github.fetch });
    // Two sources on one repository: the second is another branch (one source per repo, branch and prefix).
    await seed('t/budget');
    await seed('t/budget', 'release');

    const report = await tick({ registry: fake.registry, fetchImpl: fake.fetch });

    // The first source spends the whole budget (the token, the ref, the tree, 42 blobs); the second waits a tick.
    expect(report).toMatchObject({ sources: 2, pulled: 1 });
    expect(github.counts.token).toBe(1);
    expect(github.counts.blob).toBe(MAX_FETCHES - 3);
    expect(fake.state.released).toBe(1);
  });

  it('n3-k14-tick-cross-project: a pulled file that names another project is a sync_conflict — nothing written (K14, L10)', async () => {
    await applyProjects(operator(), [{ slug: 'root', registry_id: 7 }, { slug: 'x' }]);
    const github = githubMock('t/k14', [doc('x/y.md', 1, 'Foreign')]);
    const fake = fakeRegistry({ credential: cfg, github: github.fetch });
    seeded.push(await seedSyncSource({ repo: 't/k14', path_prefix: '' }));

    const report = await tick({ registry: fake.registry, fetchImpl: fake.fetch });

    expect(report).toMatchObject({ pulled: 1, errors: [] });
    expect(await getPage(operator(), '/x/y')).toBeNull();
    const conflicts = (await listAudit(operator(), 50)).filter((row) => row.action === 'sync_conflict');
    expect(conflicts).toHaveLength(1);
    expect(JSON.parse(conflicts[0].detail_json ?? 'null')).toMatchObject({ repo: 't/k14', path: '/x/y', originPath: 'x/y.md' });
  });
});
