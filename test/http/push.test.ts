import { beforeAll, describe, expect, it } from 'vitest';

import { sha256Hex } from '../../src/auth/cookies';
import { POST as importPost } from '../../src/plugin/routes/import';
import { POST as pushPost } from '../../src/plugin/routes/push';
import { DELETE, GET, POST as sourcesPost } from '../../src/plugin/routes/sync-sources';
import { listAudit } from '../../src/store/audit';
import { importPages } from '../../src/store/import';
import { getPage } from '../../src/store/pages';
import { applyProjects, listProjects } from '../../src/store/projects';
import { listRevisions } from '../../src/store/revisions';
import { MAX_SYNC_BATCH, listRepoPages, systemReader, upsertRepoPage } from '../../src/store/sync';
import { anonymousReader } from '../../src/store/types';
import { exec } from '../archive';
import { operator } from '../store/fixtures';
import { readSyncSource } from '../sync/db';
import { fakeContext } from './context';

/** The vitest binding `OPERATOR_TOKEN` (vitest.config.ts). */
const OPERATOR_TOKEN = 'test-operator-token';
const admin = { authorization: `Bearer ${OPERATOR_TOKEN}` };

const createRaw = async (body: unknown): Promise<Response> => {
  const { context } = fakeContext({ reader: anonymousReader, method: 'POST', body, headers: admin });
  return sourcesPost(context);
};

const createSource = async (
  name: string,
  prefix = 'docs/',
  options: { allowEmpty?: boolean } = {},
): Promise<{ id: number; token: string; status: number }> => {
  const response = await createRaw({ name, path_prefix: prefix, ...(options.allowEmpty ? { allow_empty: true } : {}) });
  // 201 for a new source, 200 when a revoked one was rotated (R-P7 M3).
  expect([200, 201]).toContain(response.status);
  const created = (await response.json()) as { id: number; token: string };
  return { ...created, status: response.status };
};

const push = async (body: unknown, token?: string, extraHeaders: Record<string, string> = {},
  rawBody?: string,
) => {
  const { context, rewrites } = fakeContext({
    reader: anonymousReader,
    method: 'POST',
    body,
    rawBody,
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
  beforeAll(async () => {
    await applyProjects(operator(), [
      { slug: 'root' },
      { slug: 'docs' },
      { slug: 'acme' },
      { slug: 'ns' },
    ]);
  });

  it('creates pages at their frontmatter levels, and a replay writes nothing', async () => {
    const { token } = await createSource('levels-owner');
    const files = [
      { path: 'docs/intro.md', body: '---\ntitle: Intro\nlevel: 2\norder: 3\n---\n\nInternal intro.' },
      { path: 'docs/guide/index.md', body: '---\ntitle: Guide\n---\n\nThe guide index.' },
    ];

    const first = await pushFiles(token, files);
    expect(first.response.status).toBe(200);
    expect(await first.response.json()).toEqual({ applied: 2, unchanged: 0, conflicts: [], errors: [] });

    const intro = await getPage(operator(), '/docs/intro');
    expect(intro).toMatchObject({ title: 'Intro', status: 'published' });
    expect(intro!.level).toBe(2);
    const guide = await getPage(operator(), '/docs/guide');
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
    expect(await getPage(operator(), '/docs/auth')).not.toBeNull();

    const wrong = await pushFiles('wrong-token', files);
    expect(wrong.rewrites).toEqual(['/404']);
    expect(wrong.response.status).toBe(404);
  });

  it('never overwrites a web page, and audits sync_conflict', async () => {
    await importPages(operator(), [{ path: '/docs/owned-by-web', title: 'Web page', level: 2, body_md: 'web body' }]);
    const { token } = await createSource('conflict-owner');

    const { response } = await pushFiles(token, [{ path: 'docs/owned-by-web.md', body: 'repo body' }]);
    expect(await response.json()).toEqual({ applied: 0, unchanged: 0, conflicts: ['/docs/owned-by-web'], errors: [] });
    expect(await getPage(operator(), '/docs/owned-by-web')).toMatchObject({ title: 'Web page', body_md: 'web body' });

    const rows = await auditFor('conflict-owner', 'sync_conflict');
    expect(rows).toHaveLength(1);
    expect(JSON.parse(rows[0].detail_json!)).toMatchObject({ path: '/docs/owned-by-web', originPath: 'docs/owned-by-web.md' });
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
    expect(await getPage(operator(), '/docs/a')).toMatchObject({ body_md: expect.stringContaining('index a') });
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
    expect(await getPage(operator(), '/docs/gone')).not.toBeNull();

    expect(await (await finish(token, ['docs/kept.md'])).json()).toEqual({ archived: 1, remaining: 0 });
    expect(await getPage(operator(), '/docs/kept')).not.toBeNull();
    expect(await getPage(operator(), '/docs/gone')).toBeNull();
    expect(await auditFor('archive-owner', 'sync_archive')).toHaveLength(1);
  });

  it('finishes more than MAX_SYNC_BATCH missing pages over repeated requests, one audit row each', async () => {
    const { token } = await createSource('mass-owner', 'docs/', { allowEmpty: true });
    const files = Array.from({ length: 60 }, (_, index) => ({
      path: `docs/mass-${String(index).padStart(3, '0')}.md`,
      body: `mass ${index}`,
    }));
    await pushFiles(token, files.slice(0, 50));
    await pushFiles(token, files.slice(50));
    expect(await getPage(operator(), '/docs/mass-000')).not.toBeNull();

    expect(await (await finish(token, [], true)).json()).toEqual({ archived: MAX_SYNC_BATCH, remaining: 10 });
    expect(await (await finish(token, [], true)).json()).toEqual({ archived: 10, remaining: 0 });
    expect(await auditFor('mass-owner', 'sync_archive')).toHaveLength(60);
  });

  it('answers 413 for 51 files or a body over 8 MB, and writes nothing', async () => {
    const { token } = await createSource('limit-owner');
    const before = (await listAudit(operator(), 500)).length;

    const tooMany = Array.from({ length: 51 }, (_, index) => ({ path: `docs/limit-${index}.md`, body: 'x' }));
    expect((await pushFiles(token, tooMany)).response.status).toBe(413);
    expect(await getPage(operator(), '/docs/limit-0')).toBeNull();

    const huge = { head: 'head-sha', files: [{ path: 'docs/huge.md', body: 'x'.repeat(9 * 1024 * 1024) }] };
    expect((await push(huge, token)).response.status).toBe(413);
    expect(await getPage(operator(), '/docs/huge')).toBeNull();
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
      allow_empty: false,
    });
    expect(sources.every((source) => !('push_token_hash' in source))).toBe(true);
    expect(text).not.toContain(token);

    expect((await revoke(id)).status).toBe(200);
    const after = await pushFiles(token, files);
    expect(after.rewrites).toEqual(['/404']);
    // Revocation leaves the pages.
    expect(await getPage(operator(), '/docs/life')).not.toBeNull();
  });

  it('answers 400 for malformed JSON and for a paths list that is not a list of strings, and archives nothing', async () => {
    const { token } = await createSource('shape-owner');
    await pushFiles(token, [{ path: 'docs/shape.md', body: 'shape body' }]);

    // The reason is part of the contract: the client prints it.
    expect(await (await push(undefined, token, {}, '{not json')).response.json()).toEqual({
      error: 'expected a JSON body',
    });
    // JSON, but not the object the route reads.
    expect(await (await push(undefined, token, {}, 'null')).response.json()).toEqual({
      error: 'expected a JSON object',
    });

    // A partial listing must never archive (K14): a `paths` that is not a list of strings is one.
    for (const paths of ['x', ['/docs/shape', 7], null]) {
      expect((await push({ head: 'head-sha', done: true, paths }, token)).response.status).toBe(400);
    }
    expect(await (await push({ head: 'head-sha', done: true, paths: 'x' }, token)).response.json()).toEqual({
      error: 'paths must be a list of the file paths this run pushed',
    });
    expect(await getPage(operator(), '/docs/shape')).not.toBeNull();
  });

  it('refuses on the declared size before reading the body, and still checks the bytes read', async () => {
    const { token } = await createSource('declared-owner');
    const small = { head: 'head-sha', files: [{ path: 'docs/declared.md', body: 'x' }] };

    expect((await push(small, token, { 'content-length': String(9 * 1024 * 1024) })).response.status).toBe(413);
    expect(await getPage(operator(), '/docs/declared')).toBeNull();

    // A header that understates the body changes nothing: the bytes read decide.
    expect((await push(small, token, { 'content-length': '1' })).response.status).toBe(200);
  });

  it('reports an invalid level and a non-canonical path per file, and audits only the level', async () => {
    const { token } = await createSource('bad-owner');
    const { response } = await pushFiles(token, [
      { path: 'docs/bad-level.md', body: '---\nlevel: 9\n---\n\nx' },
      { path: 'docs/../escape.md', body: 'x' },
      { path: 'docs/back\\slash.md', body: 'x' },
      // Percent-escapes are stored as typed and served decoded: never openable (R-P7 m5).
      { path: 'docs/%2e%2e/encoded.md', body: 'x' },
      { path: 'docs/caf%C3%A9.md', body: 'x' },
      { path: 'docs/100%.md', body: 'x' },
    ]);
    const result = (await response.json()) as { applied: number; errors: { path: string; reason: string }[] };
    // A lone percent is a name (`100%.md`), not an escape: that file syncs (R2-P7 N2).
    expect(result.applied).toBe(1);
    expect(result.errors.map((error) => `${error.path}: ${error.reason}`).sort()).toEqual(
      [
        'docs/../escape.md: non-canonical path',
        'docs/back\\slash.md: non-canonical path',
        'docs/%2e%2e/encoded.md: non-canonical path',
        'docs/bad-level.md: invalid level',
        'docs/caf%C3%A9.md: non-canonical path',
      ].sort(),
    );
    expect((await auditFor('bad-owner', 'sync_error')).map((row) => detail(row).reason)).toEqual(['invalid level']);
    for (const path of ['/docs/escape', '/docs/encoded', '/docs/caf%C3%A9', '/docs/back\\slash', '/docs/bad-level']) {
      expect(await getPage(operator(), path)).toBeNull();
    }
    expect(await getPage(operator(), '/docs/100%')).not.toBeNull();
  });

  it('audits create and revoke, refuses a live duplicate with 409, and rotates a revoked source on the same id', async () => {
    const first = await createSource('rotate-owner', 'docs/', { allowEmpty: true });
    expect(first.status).toBe(201);
    await pushFiles(first.token, [{ path: 'docs/rotate.md', body: 'rotate body' }]);

    // One live source per name and prefix (R-P7 m2): the second is a conflict, not a twin.
    expect((await createRaw({ name: 'rotate-owner', path_prefix: 'docs/' })).status).toBe(409);
    // The prefix is compared as the reads use it: `docs` and `docs/` are one source (R2-P7 N1).
    expect((await createRaw({ name: 'rotate-owner', path_prefix: 'docs' })).status).toBe(409);
    expect(await auditFor('rotate-owner', 'sync_source_create')).toHaveLength(1);

    expect((await revoke(first.id)).status).toBe(200);
    expect(await auditFor('rotate-owner', 'sync_source_revoke')).toHaveLength(1);
    // Nothing is left to revoke: the second call is the 404 of an unknown source.
    expect((await revoke(first.id)).status).toBe(404);

    // Created again after revocation, it is a rotation: the same id, so its
    // pages stay owned instead of turning into permanent K14 conflicts (R-P7 M3).
    const second = await createSource('rotate-owner');
    expect(second.status).toBe(200);
    expect(second.id).toBe(first.id);
    expect((await pushFiles(second.token, [{ path: 'docs/rotate.md', body: 'rotated body' }])).response.status).toBe(200);
    expect(await getPage(operator(), '/docs/rotate')).toMatchObject({ body_md: 'rotated body' });
    expect(await auditFor('rotate-owner', 'sync_source_rotate')).toHaveLength(1);
    expect(await auditFor('rotate-owner', 'sync_conflict')).toHaveLength(0);
    // A rotation keeps what the call left out: the operator's empty-tree switch (R2-P7 N6).
    expect((await finish(second.token, [], true)).status).toBe(200);
  });

  it('refuses a name over 100 characters and an allow_empty that is not a boolean', async () => {
    expect((await createRaw({ name: 'x'.repeat(101) })).status).toBe(400);
    expect((await createRaw({ name: 'flag-owner', allow_empty: 'yes' })).status).toBe(400);
    expect((await createRaw(null)).status).toBe(400);
    // The refused request left nothing behind: the name still creates a new source.
    expect((await createSource('flag-owner')).status).toBe(201);
  });

  it('archives everything on an empty tree only when the operator allowed it on the source', async () => {
    const plain = await createSource('switch-owner');
    await pushFiles(plain.token, [{ path: 'docs/switch.md', body: 'switch body' }]);
    // The client's allowEmpty is a statement, not a permission (R-P7 M4).
    expect((await finish(plain.token, [], true)).status).toBe(400);
    expect(await getPage(operator(), '/docs/switch')).not.toBeNull();

    const allowed = await createSource('switch-owner-allowed', 'docs/', { allowEmpty: true });
    await pushFiles(allowed.token, [{ path: 'docs/switch-allowed.md', body: 'allowed body' }]);
    expect(await (await finish(allowed.token, [], true)).json()).toEqual({ archived: 1, remaining: 0 });
    expect(await getPage(operator(), '/docs/switch-allowed')).toBeNull();
    // The source alone is not enough either: the client must still say so.
    expect((await finish(allowed.token, [])).status).toBe(400);
  });

  it('records the commit a finished push is at', async () => {
    const { token, id } = await createSource('head-owner');
    await pushFiles(token, [{ path: 'docs/head.md', body: 'head body' }]);
    await finish(token, ['docs/head.md']);
    expect((await readSyncSource(id))?.last_applied_sha).toBe('head-sha');
  });

  it('keeps the namespace a caller sends: the pushed path is the page path (P9)', async () => {
    const { token } = await createSource('ns-owner', '');
    const { response } = await pushFiles(token, [
      { path: 'warden/ns/index.md', body: 'the index' },
      { path: 'warden/ns.md', body: 'the twin' },
      { path: 'elsewhere/loose.md', body: 'loose' },
    ]);
    expect(await response.json()).toEqual({
      applied: 2,
      unchanged: 0,
      conflicts: [],
      errors: [{ path: 'warden/ns.md', reason: 'duplicate path: index.md wins' }],
    });
    expect(await getPage(operator(), '/warden/ns')).toMatchObject({ title: 'ns', body_md: 'the index' });
    expect(await getPage(operator(), '/elsewhere/loose')).toMatchObject({ body_md: 'loose' });

    // The listing is the push's own vocabulary: what it names stays, the rest goes.
    expect(await (await finish(token, ['warden/ns/index.md'])).json()).toEqual({ archived: 1, remaining: 0 });
    expect(await getPage(operator(), '/warden/ns')).not.toBeNull();
    expect(await getPage(operator(), '/elsewhere/loose')).toBeNull();
  });

  it('refuses a listing that is not the pushed file paths, because it would archive everything (P9, K14)', async () => {
    const { token } = await createSource('vocab-owner');
    await pushFiles(token, [{ path: 'docs/vocab.md', body: 'vocab body' }]);

    // The first real run of the workflow listed page paths after pushing file
    // paths, matched no page, and archived every page it had just applied.
    expect((await finish(token, ['/docs/vocab'])).status).toBe(400);
    // Mixed vocabularies, and a file that is not Markdown: the same refusal.
    expect((await finish(token, ['docs/vocab.md', '/docs/other'])).status).toBe(400);
    expect((await finish(token, ['docs/vocab.txt'])).status).toBe(400);
    expect(await getPage(operator(), '/docs/vocab')).not.toBeNull();

    // A source with a prefix, called without it: every file was refused, so the
    // listing names no page of the source. For the pages that is an empty
    // folder, and it needs the same allowance.
    const prefixed = await createSource('wipe-owner', 'acme/');
    await pushFiles(prefixed.token, [{ path: 'acme/wipe.md', body: 'wipe body' }]);
    expect((await finish(prefixed.token, ['wipe.md'])).status).toBe(400);
    expect(await getPage(operator(), '/acme/wipe')).not.toBeNull();
  });

  it('keeps a page written under an earlier rule while the new copy of its file is refused (R2-P9 F2)', async () => {
    const { token, id } = await createSource('legacy-refused-owner', 'ns/');
    await upsertRepoPage(systemReader, {
      source: (await readSyncSource(id))!,
      path: '/legacy-refused',
      originPath: 'ns/y.md',
      blobSha: 'old-rule',
      title: 'Y',
      level: 1,
      order: 0,
      body: 'stale',
    });
    // The file under its full path cannot be synced: an invalid level.
    const { response } = await pushFiles(token, [{ path: 'ns/y.md', body: '---\nlevel: 9\n---\n\nx' }]);
    expect(await response.json()).toMatchObject({ applied: 0, errors: [{ path: 'ns/y.md', reason: 'invalid level' }] });

    // The old copy stays until a run accepts the file.
    expect(await (await finish(token, ['ns/y.md'])).json()).toEqual({ archived: 0, remaining: 0 });
    expect(await listRepoPages(id)).toEqual([expect.objectContaining({ path: '/legacy-refused', status: 'published' })]);
  });

  it('archives a page left where an earlier rule put it once its file is gone from the listing (R3-P9 N1)', async () => {
    const { token, id } = await createSource('legacy-gone-owner', 'ns/');
    await upsertRepoPage(systemReader, {
      source: (await readSyncSource(id))!,
      path: '/legacy-gone',
      originPath: 'ns/gone.md',
      blobSha: 'old-rule',
      title: 'Gone',
      level: 1,
      order: 0,
      body: 'stale',
    });
    await pushFiles(token, [{ path: 'ns/kept.md', body: 'kept' }]);

    // The file was deleted from the repository, so no later run brings the page that replaces it.
    expect(await (await finish(token, ['ns/kept.md'])).json()).toEqual({ archived: 1, remaining: 0 });
    const pages = await listRepoPages(id);
    expect(pages.find((page) => page.path === '/legacy-gone')?.status).toBe('archived');
    expect(pages.find((page) => page.path === '/ns/kept')).toMatchObject({ status: 'published' });
  });

  it('refuses a listing that names none of the source while a page from an earlier rule is still live (R3-P9 N2)', async () => {
    const { token, id } = await createSource('legacy-guard-owner', 'ns/');
    // The first deploy of the push removed the prefix, so `ns/z.md` was the page /z.
    // Its file has not arrived under its full path, so nothing replaces it yet.
    await upsertRepoPage(systemReader, {
      source: (await readSyncSource(id))!,
      path: '/z',
      originPath: 'ns/z.md',
      blobSha: 'old-rule',
      title: 'Z',
      level: 1,
      order: 0,
      body: 'stale',
    });
    await pushFiles(token, [{ path: 'ns/a.md', body: 'a' }]);

    // The caller forgot the prefix. Its listing keeps the old page by its old spelling;
    // that must not let it archive every current page.
    expect((await finish(token, ['z.md', 'a.md'])).status).toBe(400);
    let pages = await listRepoPages(id);
    expect(pages.find((page) => page.path === '/z')).toMatchObject({ status: 'published' });
    expect(pages.find((page) => page.path === '/ns/a')).toMatchObject({ status: 'published' });

    // The file arrives under its full path: the old page goes and the current one stays.
    await pushFiles(token, [{ path: 'ns/z.md', body: 'fresh' }]);
    expect(await (await finish(token, ['ns/z.md', 'ns/a.md'])).json()).toEqual({ archived: 1, remaining: 0 });
    pages = await listRepoPages(id);
    expect(pages.find((page) => page.path === '/z')?.status).toBe('archived');
    expect(pages.find((page) => page.path === '/ns/a')?.status).toBe('published');
    expect(pages.find((page) => page.path === '/ns/z')?.status).toBe('published');
  });

  it('still finishes a listing that repeats files the source refused, as long as it names the pages', async () => {
    const created = (await (await createRaw({ name: 'glob-owner', glob: 'docs/**', path_prefix: 'docs/' })).json()) as { token: string };
    const { response } = await pushFiles(created.token, [
      { path: 'docs/g.md', body: 'g body' },
      { path: 'other/h.md', body: 'h body' },
    ]);
    const refused = (await response.json()) as { errors: { path: string; reason: string }[] };
    expect(refused.errors).toEqual([{ path: 'other/h.md', reason: 'outside this source' }]);

    // The client lists everything it collected, the refused file included.
    expect(await (await finish(created.token, ['docs/g.md', 'other/h.md'])).json()).toEqual({ archived: 0, remaining: 0 });
    expect(await getPage(operator(), '/docs/g')).not.toBeNull();
  });

  it('matches a listing by the page its path names, so one file spelled two ways is one page (R-P9 M1)', async () => {
    const { token } = await createSource('spell-owner');
    await pushFiles(token, [{ path: 'docs/spell.md', body: 'spell body' }]);

    for (const listing of [['./docs/spell.md'], ['/docs/spell.md'], ['docs//spell.md']]) {
      expect(await (await finish(token, listing)).json()).toEqual({ archived: 0, remaining: 0 });
    }
    expect(await getPage(operator(), '/docs/spell')).toMatchObject({ status: 'published', body_md: 'spell body' });
  });

  it('archives a page left where an earlier rule put it, once its file is pushed where the rule puts it now (R-P9 M2)', async () => {
    const { token, id } = await createSource('legacy-owner', 'ns/');
    // The first deploy of the push removed the source's prefix, so this file
    // was the page /legacy-x.
    await upsertRepoPage(systemReader, {
      source: (await readSyncSource(id))!,
      path: '/legacy-x',
      originPath: 'ns/x.md',
      blobSha: 'old-rule',
      title: 'X',
      level: 1,
      order: 0,
      body: 'stale',
    });
    await pushFiles(token, [{ path: 'ns/x.md', body: 'fresh' }]);

    expect(await (await finish(token, ['ns/x.md'])).json()).toEqual({ archived: 1, remaining: 0 });
    const pages = await listRepoPages(id);
    expect(pages.find((page) => page.path === '/legacy-x')?.status).toBe('archived');
    expect(pages.find((page) => page.path === '/ns/x')).toMatchObject({ status: 'published' });
  });

  it('accepts from a source with a prefix only the paths under it', async () => {
    const { token } = await createSource('prefix-owner', 'acme/');
    const { response } = await pushFiles(token, [
      { path: 'acme/in.md', body: 'in' },
      { path: 'docs/out.md', body: 'out' },
    ]);
    expect(await response.json()).toEqual({
      applied: 1,
      unchanged: 0,
      conflicts: [],
      errors: [{ path: 'docs/out.md', reason: 'outside this source' }],
    });
    expect(await getPage(operator(), '/acme/in')).not.toBeNull();
    expect(await getPage(operator(), '/docs/out')).toBeNull();
  });

  it('publishes again a page the source archived once its file returns', async () => {
    const { token, id } = await createSource('return-owner', 'docs/', { allowEmpty: true });
    await pushFiles(token, [{ path: 'docs/return.md', body: 'first' }]);
    expect(await (await finish(token, [], true)).json()).toEqual({ archived: 1, remaining: 0 });

    await pushFiles(token, [{ path: 'docs/return.md', body: 'second' }]);
    expect(await getPage(operator(), '/docs/return')).toMatchObject({ status: 'published', body_md: 'second' });
    expect((await listRepoPages(id)).map((page) => page.status)).toEqual(['published']);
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

  it('refuses a cross-project collision and a project mismatch as sync_conflict (K14, L10)', async () => {
    const current = (await listProjects()).map((project) => ({ slug: project.slug }));
    await applyProjects(operator(), [...current, { slug: 'a' }, { slug: 'x' }]);
    const projects = await listProjects();
    const aId = projects.find((project) => project.slug === 'a')!.id;
    await importPages(operator(), [{ path: '/x/y', title: 'X page', level: 1, body_md: 'x body' }]);

    const token = 'cross-project-push-token';
    await exec(
      `INSERT INTO sync_sources (project_id, repo, branch, glob, path_prefix, push_token_hash)
       VALUES (?, 'a-push', NULL, '**/*.md', 'x/', ?)`,
      aId,
      await sha256Hex(token),
    );

    // K14: project x owns /x/y; the source bound to project a pushes x/y.md.
    const collision = await pushFiles(token, [{ path: 'x/y.md', body: 'evil body' }]);
    expect(await collision.response.json()).toEqual({ applied: 0, unchanged: 0, conflicts: ['/x/y'], errors: [] });
    expect(await getPage(operator(), '/x/y')).toMatchObject({ title: 'X page', body_md: 'x body' });
    expect((await auditFor('a-push', 'sync_conflict')).some((row) => detail(row).path === '/x/y')).toBe(true);

    // L10: no page exists, but the source bound to project a names project a for
    // a path that belongs to project x: refused, audited, nothing written.
    const mismatch = await pushFiles(token, [{ path: 'x/clean.md', body: 'clean body' }]);
    expect(await mismatch.response.json()).toEqual({ applied: 0, unchanged: 0, conflicts: ['/x/clean'], errors: [] });
    expect(await getPage(operator(), '/x/clean')).toBeNull();
    expect((await auditFor('a-push', 'sync_conflict')).some((row) => detail(row).path === '/x/clean')).toBe(true);
  });

  it('refuses a push source whose prefix names a missing project or would capture foreign pages', async () => {
    const missing = await createRaw({ name: 'ghost-owner', path_prefix: 'ghost/' });
    expect(missing.status).toBe(409);
    expect(((await missing.json()) as { error: string }).error).toContain('ghost');

    await importPages(operator(), [
      { path: '/capture/x', title: 'Captured', level: 1, body_md: 'captured body' },
    ]);
    // Rows that predate the L10 invariant: the database now refuses a project
    // over existing pages (0011's projects_no_capture_insert), so the guard is
    // dropped here to prove the store's own refusal, which names the prefix.
    await exec(`DROP TRIGGER IF EXISTS projects_no_capture_insert`);
    await exec(`INSERT INTO projects (slug, source_kind) VALUES ('capture', 'github_push')`);
    const capturing = await createRaw({ name: 'capture-owner', path_prefix: 'capture/' });
    expect(capturing.status).toBe(409);
    expect(((await capturing.json()) as { error: string }).error).toContain('capture');
  });
});
