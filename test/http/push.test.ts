import { describe, expect, it } from 'vitest';

import { POST as importPost } from '../../src/plugin/routes/import';
import { POST as pushPost } from '../../src/plugin/routes/push';
import { DELETE, GET, POST as sourcesPost } from '../../src/plugin/routes/sync-sources';
import { listAudit } from '../../src/store/audit';
import { importPages } from '../../src/store/import';
import { getPage } from '../../src/store/pages';
import { listRevisions } from '../../src/store/revisions';
import { MAX_SYNC_BATCH } from '../../src/store/sync';
import { anonymousReader } from '../../src/store/types';
import { operator } from '../store/fixtures';
import { fakeContext } from './context';

/** The vitest binding `OPERATOR_TOKEN` (vitest.config.ts). */
const OPERATOR_TOKEN = 'test-operator-token';
const admin = { authorization: `Bearer ${OPERATOR_TOKEN}` };

const createSource = async (name: string, prefix = 'docs/'): Promise<{ id: number; token: string }> => {
  const { context } = fakeContext({
    reader: anonymousReader,
    method: 'POST',
    body: { name, path_prefix: prefix },
    headers: admin,
  });
  const response = await sourcesPost(context);
  expect(response.status).toBe(201);
  return (await response.json()) as { id: number; token: string };
};

const push = async (body: unknown, token?: string, extraHeaders: Record<string, string> = {}) => {
  const { context, rewrites } = fakeContext({
    reader: anonymousReader,
    method: 'POST',
    body,
    headers: { ...(token === undefined ? {} : { authorization: `Bearer ${token}` }), ...extraHeaders },
  });
  return { response: await pushPost(context), rewrites };
};

const pushFiles = (token: string, files: { path: string; body: string }[]) =>
  push({ head: 'head-sha', files }, token);

const finish = async (token: string, paths: string[], allowEmpty = false) => {
  const { context } = fakeContext({
    reader: anonymousReader,
    method: 'POST',
    body: { head: 'head-sha', done: true, paths, ...(allowEmpty ? { allowEmpty: true } : {}) },
    headers: { authorization: `Bearer ${token}` },
  });
  return pushPost(context);
};

const revoke = async (id: number) => {
  const { context } = fakeContext({
    reader: anonymousReader,
    method: 'DELETE',
    params: { id: String(id) },
    headers: admin,
  });
  return DELETE(context);
};

const listSources = async (): Promise<Response> => {
  const { context } = fakeContext({ reader: anonymousReader, headers: admin });
  return GET(context);
};

type AuditLine = Awaited<ReturnType<typeof listAudit>>[number];

const detail = (row: AuditLine): Record<string, unknown> => JSON.parse(row.detail_json ?? '{}') as Record<string, unknown>;

const auditFor = async (name: string, action: string): Promise<AuditLine[]> =>
  (await listAudit(operator(), 500)).filter((row) => row.action === action && detail(row).repo === name);

describe('push sync (P7)', () => {
  it('creates pages at their frontmatter levels, and a replay writes nothing', async () => {
    const { token } = await createSource('levels-owner');
    const files = [
      { path: 'docs/intro.md', body: '---\ntitle: Intro\nlevel: 2\norder: 3\n---\n\nInternal intro.' },
      { path: 'docs/guide/index.md', body: '---\ntitle: Guide\n---\n\nThe guide index.' },
    ];

    const first = await pushFiles(token, files);
    expect(first.response.status).toBe(200);
    expect(await first.response.json()).toEqual({ applied: 2, unchanged: 0, conflicts: [], errors: [] });

    const intro = await getPage(operator(), '/intro');
    expect(intro).toMatchObject({ title: 'Intro', status: 'published' });
    expect(intro!.level).toBe(2);
    const guide = await getPage(operator(), '/guide');
    expect(guide).toMatchObject({ title: 'Guide' });
    expect(guide!.body_md).toContain('The guide index.');

    // Content decides: an identical second push writes no revision, no audit row.
    const before = (await listAudit(operator(), 500)).length;
    const revisionCount = (await listRevisions(operator(), intro!.id)).length;
    const second = await pushFiles(token, files);
    expect(await second.response.json()).toEqual({ applied: 0, unchanged: 2, conflicts: [], errors: [] });
    expect((await listAudit(operator(), 500)).length).toBe(before);
    expect(await listRevisions(operator(), intro!.id)).toHaveLength(revisionCount);
  });

  it('ignores cookies: no bearer is the 404 body, a bearer without a cookie works, a wrong token is the 404 body', async () => {
    const { token } = await createSource('auth-owner');
    const files = [{ path: 'docs/auth.md', body: 'auth content' }];

    const cookieOnly = await push({ head: 'head-sha', files }, undefined, { cookie: '__Host-strata=stolen' });
    expect(cookieOnly.rewrites).toEqual(['/404']);
    expect(cookieOnly.response.status).toBe(404);

    const bearer = await pushFiles(token, files);
    expect(bearer.response.status).toBe(200);
    expect(await getPage(operator(), '/auth')).not.toBeNull();

    const wrong = await pushFiles('wrong-token', files);
    expect(wrong.rewrites).toEqual(['/404']);
    expect(wrong.response.status).toBe(404);
  });

  it('never overwrites a web page, and audits sync_conflict', async () => {
    await importPages(operator(), [{ path: '/owned-by-web', title: 'Web page', level: 2, body_md: 'web body' }]);
    const { token } = await createSource('conflict-owner');

    const { response } = await pushFiles(token, [{ path: 'docs/owned-by-web.md', body: 'repo body' }]);
    expect(await response.json()).toEqual({ applied: 0, unchanged: 0, conflicts: ['/owned-by-web'], errors: [] });
    expect(await getPage(operator(), '/owned-by-web')).toMatchObject({ title: 'Web page', body_md: 'web body' });

    const rows = await auditFor('conflict-owner', 'sync_conflict');
    expect(rows).toHaveLength(1);
    expect(JSON.parse(rows[0].detail_json!)).toMatchObject({ path: '/owned-by-web', originPath: 'docs/owned-by-web.md' });
  });

  it('resolves a.md next to a/index.md to one page where index.md wins', async () => {
    const { token } = await createSource('dup-owner');
    const { response } = await pushFiles(token, [
      { path: 'docs/a.md', body: 'plain a' },
      { path: 'docs/a/index.md', body: 'index a' },
    ]);
    expect(await response.json()).toEqual({
      applied: 1,
      unchanged: 0,
      conflicts: [],
      errors: [{ path: 'docs/a.md', reason: 'duplicate path: index.md wins' }],
    });
    expect(await getPage(operator(), '/a')).toMatchObject({ body_md: expect.stringContaining('index a') });
  });

  it('archives only pages missing from paths, and refuses an empty tree without allowEmpty', async () => {
    const { token } = await createSource('archive-owner');
    await pushFiles(token, [
      { path: 'docs/kept.md', body: 'kept body' },
      { path: 'docs/gone.md', body: 'gone body' },
    ]);

    // An empty tree would otherwise archive everything: 400, nothing archived.
    const refused = await finish(token, []);
    expect(refused.status).toBe(400);
    expect(await getPage(operator(), '/gone')).not.toBeNull();

    expect(await (await finish(token, ['/kept'])).json()).toEqual({ archived: 1, remaining: 0 });
    expect(await getPage(operator(), '/kept')).not.toBeNull();
    expect(await getPage(operator(), '/gone')).toBeNull();
    expect(await auditFor('archive-owner', 'sync_archive')).toHaveLength(1);
  });

  it('finishes more than MAX_SYNC_BATCH missing pages over repeated requests, one audit row each', async () => {
    const { token } = await createSource('mass-owner');
    const files = Array.from({ length: 60 }, (_, index) => ({
      path: `docs/mass-${String(index).padStart(3, '0')}.md`,
      body: `mass ${index}`,
    }));
    await pushFiles(token, files.slice(0, 50));
    await pushFiles(token, files.slice(50));
    expect(await getPage(operator(), '/mass-000')).not.toBeNull();

    expect(await (await finish(token, [], true)).json()).toEqual({ archived: MAX_SYNC_BATCH, remaining: 10 });
    expect(await (await finish(token, [], true)).json()).toEqual({ archived: 10, remaining: 0 });
    expect(await auditFor('mass-owner', 'sync_archive')).toHaveLength(60);
  });

  it('answers 413 for 51 files or a body over 8 MB, and writes nothing', async () => {
    const { token } = await createSource('limit-owner');
    const before = (await listAudit(operator(), 500)).length;

    const tooMany = Array.from({ length: 51 }, (_, index) => ({ path: `docs/limit-${index}.md`, body: 'x' }));
    expect((await pushFiles(token, tooMany)).response.status).toBe(413);
    expect(await getPage(operator(), '/limit-0')).toBeNull();

    const huge = { head: 'head-sha', files: [{ path: 'docs/huge.md', body: 'x'.repeat(9 * 1024 * 1024) }] };
    expect((await push(huge, token)).response.status).toBe(413);
    expect(await getPage(operator(), '/huge')).toBeNull();
    expect((await listAudit(operator(), 500)).length).toBe(before);
  });

  it('returns the token once, revokes it, and never lists a hash', async () => {
    const { token, id } = await createSource('life-owner');
    const files = [{ path: 'docs/life.md', body: 'life body' }];
    expect((await pushFiles(token, files)).response.status).toBe(200);

    const listResponse = await listSources();
    const text = await listResponse.text();
    const { sources } = JSON.parse(text) as {
      sources: { id: number; name: string; glob: string; path_prefix: string; revoked: boolean }[];
    };
    // The file's other tests left sources behind too; this one is on the list, hashless.
    expect(sources.find((source) => source.id === id)).toEqual({
      id,
      name: 'life-owner',
      glob: '**/*.md',
      path_prefix: 'docs/',
      revoked: false,
    });
    expect(sources.every((source) => !('push_token_hash' in source))).toBe(true);
    expect(text).not.toContain(token);

    expect((await revoke(id)).status).toBe(200);
    const after = await pushFiles(token, files);
    expect(after.rewrites).toEqual(['/404']);
    // Revocation leaves the pages.
    expect(await getPage(operator(), '/life')).not.toBeNull();
  });

  it('the smoke: a tokenless push answers 404 from the same producer as another route', async () => {
    const { rewrites } = await push({ head: 'head-sha', files: [] });
    expect(rewrites).toEqual(['/404']);

    const { context, rewrites: importRewrites } = fakeContext({
      reader: anonymousReader,
      method: 'POST',
      body: [{ path: '/imported-elsewhere', title: 'x', level: 1, body_md: 'x' }],
    });
    await importPost(context);
    expect(importRewrites).toEqual(rewrites);
  });
});
