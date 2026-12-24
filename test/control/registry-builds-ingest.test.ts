/**
 * C1 — the compile ingest relay `POST /_strata/c/registry/builds/<id>/ingest`
 * (design v0.8 §8.2, §3.1; K2, K7, K15, K18; L1, L2). The relay takes the
 * site's operator token (R2's registry API shape), forwards the batch unchanged
 * to the site's `/_strata/admin/compile` with the unsealed token, and advances
 * the build row to `active` (receipt holds counts and audit ids) or `refused`
 * with the reason.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { mintCliBearer } from '../../src/auth/cli-bearer';
import { sha256Hex } from '../../src/auth/cookies';
import worker from '../../src/control/worker';
import { getBuild, markBuildRunning, queueBuild } from '../../src/store/registry/builds';
import { createProject } from '../../src/store/registry/projects';
import { putSecret } from '../../src/store/registry/secrets';
import { createSite } from '../../src/store/registry/sites';
import type { Operator } from '../../src/store/registry/types';
import { controlEnv, registryExecute } from './env';

// M2: pause one request after its preflight read of the site, before its refusal.
const siteGate = vi.hoisted(() => ({
  wait: null as null | (() => Promise<void>),
  reached: null as null | (() => void),
}));

vi.mock('../../src/store/registry/sites', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/store/registry/sites')>();
  return {
    ...actual,
    getSite: async (operator: Parameters<typeof actual.getSite>[0], id: number) => {
      const site = await actual.getSite(operator, id);
      if (siteGate.wait) {
        const wait = siteGate.wait;
        siteGate.wait = null;
        siteGate.reached?.();
        await wait();
      }
      return site;
    },
  };
});

const ORIGIN = 'https://control.test';
const admin: Operator = { sub: 'op-1', perms: ['site:create', 'site:admin', 'build:run'] };

let counter = 0;
const nextSlug = (): string => `ingest-site-${(counter += 1)}`;

function request(path: string, init: RequestInit = {}): Promise<Response> {
  return worker.fetch(new Request(`${ORIGIN}${path}`, init), controlEnv());
}

function bearer(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

async function fixture(
  options: {
    domain?: string | null;
    mode?: 'static' | 'server';
    running?: boolean;
    secret?: boolean;
    kind?: 'ingest' | 'site' | 'deploy';
    projectSlug?: string;
    sourceCommit?: string | null;
    compilerSha?: string | null;
  } = {},
): Promise<{ siteId: number; buildId: number; token: string }> {
  const slug = nextSlug();
  const token = `site-token-${slug}`;
  const site = await createSite(admin, {
    slug,
    name: 'Ingest relay fixture',
    runtime: 'bun',
    domain: options.domain === undefined ? 'https://site.test' : options.domain,
    operator_token_sha256: await sha256Hex(token),
  });
  if (options.secret !== false) {
    await putSecret(admin, { site_id: site.id, kind: 'site_operator', name: 'operator', plaintext: token });
  }
  const project = options.projectSlug
    ? await createProject(admin, { site_id: site.id, slug: options.projectSlug, source_kind: 'compiler' })
    : null;
  const build = await queueBuild(admin, {
    site_id: site.id,
    project_id: project?.id ?? null,
    kind: options.kind ?? 'ingest',
    trigger: 'manual',
    mode: options.mode ?? 'server',
    source_commit: options.sourceCommit ?? null,
    compiler_sha256: options.compilerSha ?? null,
  });
  if (options.running !== false) await markBuildRunning(admin, build.id);
  return { siteId: site.id, buildId: build.id, token };
}

const batch = {
  project: 'root',
  source_commit: 'a'.repeat(40),
  compiler_sha256: 'b'.repeat(64),
  pages: [{ path: 'one.md', title: 'One', body_md: 'One body' }],
};

const ingest = (buildId: number, token: string | undefined, body: unknown = batch) =>
  request(`/_strata/c/registry/builds/${buildId}/ingest`, {
    method: 'POST',
    headers: {
      ...(token === undefined ? {} : bearer(token)),
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the compile ingest relay (C1)', () => {
  it('K7: no bearer, a cookie or a CLI bearer is 401 and nothing is forwarded', async () => {
    const { buildId } = await fixture();
    const fetchStub = vi.fn();
    vi.stubGlobal('fetch', fetchStub);
    const cli = await mintCliBearer(controlEnv(), { sub: 'op-1', perms: ['build:run'] });

    const none = await request(`/_strata/c/registry/builds/${buildId}/ingest`, {
      method: 'POST',
      body: JSON.stringify(batch),
    });
    expect(none.status).toBe(401);
    const cookie = await request(`/_strata/c/registry/builds/${buildId}/ingest`, {
      method: 'POST',
      headers: { cookie: '__Host-strata=x' },
      body: JSON.stringify(batch),
    });
    expect(cookie.status).toBe(401);
    expect((await ingest(buildId, cli)).status).toBe(401);
    expect(fetchStub).not.toHaveBeenCalled();
    expect((await getBuild(admin, buildId))?.state).toBe('running');
  });

  it('K15: an unknown site token is the one 404, byte-identical to any other 404, nothing forwarded', async () => {
    const { buildId } = await fixture();
    const fetchStub = vi.fn();
    vi.stubGlobal('fetch', fetchStub);
    const unknown = await ingest(buildId, 'unknown-site-token-0001');
    expect(unknown.status).toBe(404);
    const cli = await mintCliBearer(controlEnv(), { sub: 'op-1', perms: ['build:run'] });
    const missing = await request('/_strata/c/registry/builds/999999', { headers: bearer(cli) });
    expect(missing.status).toBe(404);
    expect(await unknown.text()).toBe(await missing.text());
    expect(fetchStub).not.toHaveBeenCalled();
    console.log('c1-compile-404 rc=0 relay=builds-ingest');
  });

  it('K2: another site’s build is the one 404, nothing forwarded', async () => {
    const a = await fixture();
    const b = await fixture();
    const fetchStub = vi.fn();
    vi.stubGlobal('fetch', fetchStub);
    const response = await ingest(b.buildId, a.token);
    expect(response.status).toBe(404);
    expect(fetchStub).not.toHaveBeenCalled();
    expect((await getBuild(admin, b.buildId))?.state).toBe('running');
  });

  it('forwards the batch with the unsealed site token and finalises the build active with its receipt', async () => {
    const { buildId, token } = await fixture({
      projectSlug: 'root',
      sourceCommit: batch.source_commit,
      compilerSha: batch.compiler_sha256,
    });
    const calls: { url: string; init?: RequestInit }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, init });
        return new Response(JSON.stringify({ pages: 1, revisions: 1, conflicts: 0, audit_ids: [41] }), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        });
      }),
    );
    const response = await ingest(buildId, token);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ingested: 1, revisions: 1, audit_ids: [41], conflicts: 0 });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://site.test/_strata/admin/compile');
    expect(calls[0].init?.method).toBe('POST');
    const headers = calls[0].init?.headers as Record<string, string>;
    expect(headers.authorization).toBe(`Bearer ${token}`);
    expect(calls[0].init?.body).toBe(JSON.stringify(batch));

    const build = await getBuild(admin, buildId);
    expect(build?.state).toBe('active');
    expect(build?.finished_at).not.toBeNull();
    expect(JSON.parse(build!.receipt_json!)).toEqual({ pages: 1, revisions: 1, audit_ids: [41], conflicts: 0 });
  });

  it('a refused batch ends the build refused with the site’s reason', async () => {
    const { buildId, token } = await fixture();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify({ error: 'at most 50 pages per compile' }), {
          status: 400,
          headers: { 'content-type': 'application/json' },
        }),
      ),
    );
    const response = await ingest(buildId, token);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'at most 50 pages per compile', refused: true });
    const build = await getBuild(admin, buildId);
    expect(build?.state).toBe('refused');
    expect(build?.error_category).toBe('at most 50 pages per compile');
    expect(build?.finished_at).not.toBeNull();
  });

  it('a static build, a build that is not running, or a missing token secret is refused with the reason', async () => {
    const fetchStub = vi.fn();
    vi.stubGlobal('fetch', fetchStub);

    const staticBuild = await fixture({ mode: 'static' });
    const refused = await ingest(staticBuild.buildId, staticBuild.token);
    expect(refused.status).toBe(409);
    expect((await getBuild(admin, staticBuild.buildId))?.state).toBe('refused');
    expect(fetchStub).not.toHaveBeenCalled();

    const queued = await fixture({ running: false });
    const notRunning = await ingest(queued.buildId, queued.token);
    expect(notRunning.status).toBe(409);
    expect((await getBuild(admin, queued.buildId))?.state).toBe('queued');
    expect(fetchStub).not.toHaveBeenCalled();

    const noSecret = await fixture({ secret: false });
    const missing = await ingest(noSecret.buildId, noSecret.token);
    expect(missing.status).toBe(409);
    expect((await getBuild(admin, noSecret.buildId))?.state).toBe('refused');
    expect(fetchStub).not.toHaveBeenCalled();
  });

  it('F1: a running site build or a batch whose project, commit or sha differs is 409, row untouched, nothing forwarded', async () => {
    const fetchStub = vi.fn(async () =>
      new Response(JSON.stringify({ pages: 1, revisions: 1, conflicts: 0, audit_ids: [7] }), {
        status: 201,
        headers: { 'content-type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchStub);

    const siteBuild = await fixture({ kind: 'site' });
    expect((await ingest(siteBuild.buildId, siteBuild.token)).status).toBe(409);
    expect((await getBuild(admin, siteBuild.buildId))?.state).toBe('running');

    const other = await fixture({ projectSlug: 'root' });
    expect((await ingest(other.buildId, other.token, { ...batch, project: 'other' })).status).toBe(409);
    expect((await getBuild(admin, other.buildId))?.state).toBe('running');

    const commit = await fixture({ sourceCommit: 'b'.repeat(40) });
    expect((await ingest(commit.buildId, commit.token)).status).toBe(409);
    expect((await getBuild(admin, commit.buildId))?.state).toBe('running');

    const sha = await fixture({ compilerSha: 'c'.repeat(64) });
    expect((await ingest(sha.buildId, sha.token)).status).toBe(409);
    expect((await getBuild(admin, sha.buildId))?.state).toBe('running');

    expect(fetchStub).not.toHaveBeenCalled();
  });

  it('F2: two concurrent requests forward once and the loser is 409', async () => {
    const { buildId, token } = await fixture();
    let calls = 0;
    // Both requests are issued in one tick, so each reads the build (getBuild)
    // before either reaches claimBuildForIngest — the ordering this test kills.
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        calls += 1;
        await new Promise((resolve) => setTimeout(resolve, 20));
        return new Response(JSON.stringify({ pages: 1, revisions: 1, conflicts: 0, audit_ids: [9] }), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        });
      }),
    );
    const [first, second] = await Promise.all([ingest(buildId, token), ingest(buildId, token)]);
    expect(calls).toBe(1);
    expect([first.status, second.status].sort()).toEqual([200, 409]);
    expect((await getBuild(admin, buildId))?.state).toBe('active');
  });

  it('F3: a site 5xx or a fetch error keeps the build running and claimed and answers 502', async () => {
    const { buildId, token } = await fixture();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify({ error: 'site exploded' }), {
          status: 500,
          headers: { 'content-type': 'application/json' },
        }),
      ),
    );
    expect((await ingest(buildId, token)).status).toBe(502);
    const build = await getBuild(admin, buildId);
    expect(build?.state).toBe('running');
    expect(build?.receipt_json).not.toBeNull();
    expect(build?.finished_at).toBeNull();

    const network = await fixture();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('network down');
      }),
    );
    expect((await ingest(network.buildId, network.token)).status).toBe(502);
    const networkBuild = await getBuild(admin, network.buildId);
    expect(networkBuild?.state).toBe('running');
    expect(networkBuild?.receipt_json).not.toBeNull();
  });

  it('F3: a receipt-write failure after a committed import keeps the build running and claimed and answers 502', async () => {
    const { buildId, token } = await fixture();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify({ pages: 1, revisions: 1, conflicts: 0, audit_ids: [11] }), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        }),
      ),
    );
    await registryExecute(
      `CREATE TRIGGER test_fail_receipt BEFORE UPDATE ON builds WHEN NEW.state = 'active' BEGIN SELECT RAISE(ABORT, 'test receipt failure'); END`,
    );
    try {
      expect((await ingest(buildId, token)).status).toBe(502);
    } finally {
      await registryExecute('DROP TRIGGER IF EXISTS test_fail_receipt');
    }
    const build = await getBuild(admin, buildId);
    expect(build?.state).toBe('running');
    expect(build?.receipt_json).not.toBeNull();
  });

  it('F6: an http site is refused before the secret is unsealed and a 307 is not followed', async () => {
    const fetchStub = vi.fn(async () =>
      new Response(JSON.stringify({ pages: 1, revisions: 1, conflicts: 0, audit_ids: [3] }), {
        status: 201,
        headers: { 'content-type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchStub);
    const cleartext = await fixture({ domain: 'http://site.test' });
    const refused = await ingest(cleartext.buildId, cleartext.token);
    expect(refused.status).toBe(409);
    expect((await getBuild(admin, cleartext.buildId))?.state).toBe('refused');
    expect(fetchStub).not.toHaveBeenCalled();

    const calls: { url: string; init?: RequestInit }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, init });
        return new Response(null, { status: 307, headers: { location: 'https://evil.test/' } });
      }),
    );
    const redirect = await fixture();
    const response = await ingest(redirect.buildId, redirect.token);
    expect(response.status).toBe(502);
    expect(calls).toHaveLength(1);
    expect(calls[0].init?.redirect).toBe('manual');
    expect(calls[0].init?.signal).toBeDefined();
    const build = await getBuild(admin, redirect.buildId);
    expect(build?.state).toBe('running');
    expect(build?.receipt_json).not.toBeNull();
  });

  it('M2: a preflight refusal racing a claim leaves the build running and claimed', async () => {
    const { siteId, buildId, token } = await fixture({ domain: null });
    let release!: () => void;
    let reached!: () => void;
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    const paused = new Promise<void>((resolve) => {
      reached = resolve;
    });
    siteGate.wait = () => wait;
    siteGate.reached = reached;
    try {
      const first = ingest(buildId, token);
      await paused;
      // The first request read the site (no domain) and paused before its
      // refusal; the domain is set and a second request claims the build.
      await registryExecute(`UPDATE sites SET domain = 'https://site.test' WHERE id = ?`, siteId);
      vi.stubGlobal(
        'fetch',
        vi.fn(async () =>
          new Response(JSON.stringify({ error: 'site exploded' }), {
            status: 500,
            headers: { 'content-type': 'application/json' },
          }),
        ),
      );
      expect((await ingest(buildId, token)).status).toBe(502);
      const claimed = await getBuild(admin, buildId);
      expect(claimed?.state).toBe('running');
      expect(claimed?.receipt_json).not.toBeNull();

      release();
      const refused = await first;
      expect(refused.status).toBe(409);
      expect(await refused.json()).not.toHaveProperty('refused', true);
      const after = await getBuild(admin, buildId);
      expect(after?.state).toBe('running');
      expect(after?.receipt_json).toBe(claimed?.receipt_json);
      expect(after?.finished_at).toBeNull();
    } finally {
      siteGate.wait = null;
      siteGate.reached = null;
    }
  });

  it('N1: a build whose project belongs to another site is 409, row untouched, nothing forwarded', async () => {
    const local = await fixture();
    const otherSite = await createSite(admin, {
      slug: nextSlug(),
      name: 'Other site',
      runtime: 'bun',
      domain: 'https://other.test',
    });
    const foreign = await createProject(admin, { site_id: otherSite.id, slug: 'root', source_kind: 'compiler' });
    const build = await queueBuild(admin, {
      site_id: local.siteId,
      project_id: foreign.id,
      kind: 'ingest',
      trigger: 'manual',
      mode: 'server',
      source_commit: batch.source_commit,
      compiler_sha256: batch.compiler_sha256,
    });
    await markBuildRunning(admin, build.id);
    const fetchStub = vi.fn(async () =>
      new Response(JSON.stringify({ pages: 1, revisions: 1, conflicts: 0, audit_ids: [4] }), {
        status: 201,
        headers: { 'content-type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchStub);
    const response = await ingest(build.id, local.token);
    expect(response.status).toBe(409);
    expect((await getBuild(admin, build.id))?.state).toBe('running');
    expect(fetchStub).not.toHaveBeenCalled();
  });

  it('N2: an unseal failure before the fetch fails the build instead of leaving it claimed', async () => {
    const { siteId, buildId, token } = await fixture();
    const fetchStub = vi.fn();
    vi.stubGlobal('fetch', fetchStub);
    await registryExecute(`UPDATE secrets SET ciphertext = 'not-v1' WHERE site_id = ?`, siteId);
    const response = await ingest(buildId, token);
    expect(response.status).toBe(502);
    expect(fetchStub).not.toHaveBeenCalled();
    expect((await getBuild(admin, buildId))?.state).toBe('failed');
  });
});
