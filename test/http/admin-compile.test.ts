/**
 * C1 — `POST /_strata/admin/compile` (design v0.8 §8.2; K12, K15, K18): the
 * operator token is K15's (unset or wrong is the one 404, byte-identical to any
 * other 404), every malformed batch is refused before a write, a valid batch
 * writes its pages, revisions and `compile_import` audit rows in one
 * transaction, and a failing audit trigger refuses the whole batch.
 */
import { describe, expect, it } from 'vitest';

import { POST as compilePost } from '../../src/plugin/routes/admin-compile';
import { POST as importPost } from '../../src/plugin/routes/import';
import { listAudit } from '../../src/store/audit';
import { getPage } from '../../src/store/pages';
import { applyProjects, listProjects } from '../../src/store/projects';
import { anonymousReader } from '../../src/store/types';
import { allRows, failAuditInserts } from '../archive';
import { operator } from '../store/fixtures';
import { fakeContext } from './context';

const TOKEN = 'test-operator-token';

const post = async (body: unknown, token?: string) => {
  const { context, rewrites } = fakeContext({
    reader: anonymousReader,
    method: 'POST',
    body,
    headers: token === undefined ? {} : { authorization: `Bearer ${token}` },
  });
  return { response: await compilePost(context), rewrites };
};

const batchOf = (pages: unknown[], project = 'root') => ({
  project,
  source_commit: 'a'.repeat(40),
  compiler_sha256: 'a'.repeat(64),
  pages,
});

const pageOf = (path: string, extra: Record<string, unknown> = {}) => ({
  path,
  title: `Title ${path}`,
  body_md: `Body of ${path}`,
  ...extra,
});

const tableCounts = async (): Promise<Record<string, number>> => {
  const count = async (table: string): Promise<number> =>
    (await allRows<{ n: number }>(`SELECT count(*) AS n FROM ${table}`))[0].n;
  return {
    pages: await count('pages'),
    revisions: await count('revisions'),
    attachments: await count('attachments'),
    audit: await count('audit'),
  };
};

describe('POST /_strata/admin/compile (C1, K15, K18, K12)', () => {
  it('K15: no token, a wrong token or an absent secret is the one 404, byte-identical to any other 404', async () => {
    const bodies: string[] = [];
    for (const token of [undefined, 'wrong', '']) {
      const { response, rewrites } = await post(batchOf([pageOf('c15/x.md')]), token);
      expect(response.status).toBe(404);
      expect(rewrites).toEqual(['/404']);
      bodies.push(await response.text());
    }
    const { context } = fakeContext({
      reader: anonymousReader,
      method: 'POST',
      body: [],
      headers: { cookie: '__Host-strata=x' },
    });
    const other = await importPost(context);
    expect(other.status).toBe(404);
    const otherBody = await other.text();
    expect(bodies.every((body) => body === otherBody)).toBe(true);
    expect(await getPage(operator(), '/c15/x')).toBeNull();
    console.log('c1-compile-404 rc=0 route=admin-compile');
  });

  it('imports a valid batch behind the operator token and answers the counts and audit ids', async () => {
    const { response } = await post(batchOf([pageOf('compiled/one.md', { level: 2 }), pageOf('compiled/two.md')]), TOKEN);
    expect(response.status).toBe(201);
    const body = (await response.json()) as { pages: number; revisions: number; audit_ids: number[] };
    expect(body.pages).toBe(2);
    expect(body.revisions).toBe(2);
    expect(body.audit_ids).toHaveLength(2);
    expect(new Set(body.audit_ids).size).toBe(2);
    expect(await getPage(operator(), '/compiled/one')).toMatchObject({ title: 'Title compiled/one.md', level: 2 });
    const audits = (await listAudit(operator(), 500)).filter((row) => row.action === 'compile_import');
    expect(audits.some((row) => body.audit_ids.includes(row.id))).toBe(true);
  });

  it('refuses malformed JSON, a non-object batch and an over-cap batch with 400 and writes nothing', async () => {
    const { context: rawContext } = fakeContext({
      reader: anonymousReader,
      method: 'POST',
      rawBody: '{not json',
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect((await compilePost(rawContext)).status).toBe(400);

    const counts = await tableCounts();
    expect((await post('nope', TOKEN)).response.status).toBe(400);
    expect((await post({ project: 'root', source_commit: 'c', compiler_sha256: 'h', pages: 'x' }, TOKEN)).response.status).toBe(400);
    const tooMany = Array.from({ length: 51 }, (_, index) => pageOf(`overcap/p-${index}.md`));
    expect((await post(batchOf(tooMany), TOKEN)).response.status).toBe(400);
    expect(await tableCounts()).toEqual(counts);
  });

  it('a project-scoped batch lands under its prefix; a path outside the project is refused', async () => {
    const slugs = (await listProjects()).map((project) => project.slug);
    if (!slugs.includes('docs')) await applyProjects(operator(), [{ slug: 'root' }, { slug: 'docs' }]);
    const ok = await post(batchOf([pageOf('guide/start.md')], 'docs'), TOKEN);
    expect(ok.response.status).toBe(201);
    expect(await getPage(operator(), '/docs/guide/start')).toMatchObject({ title: 'Title guide/start.md' });

    const counts = await tableCounts();
    const refused = await post(batchOf([pageOf('docs/escape.md')], 'root'), TOKEN);
    expect(refused.response.status).toBe(400);
    expect(await tableCounts()).toEqual(counts);
  });

  it('K12: a failing audit trigger refuses the whole batch and writes no page or revision', async () => {
    const counts = await tableCounts();
    await failAuditInserts(true);
    try {
      await expect(post(batchOf([pageOf('audit-route/x.md')]), TOKEN)).rejects.toThrow(/test audit failure/i);
    } finally {
      await failAuditInserts(false);
    }
    expect(await tableCounts()).toEqual(counts);
    expect(await getPage(operator(), '/audit-route/x')).toBeNull();
  });

  it('M3: a chunked body over 8 MB with no Content-Length is refused 413 and cancelled at the cap', async () => {
    const chunk = new Uint8Array(1024 * 1024);
    let pulled = 0;
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (pulled >= 12) {
          controller.close();
          return;
        }
        pulled += 1;
        controller.enqueue(chunk);
      },
      cancel() {
        cancelled = true;
      },
    });
    const { context } = fakeContext({
      reader: anonymousReader,
      method: 'POST',
      streamBody: stream,
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    const response = await compilePost(context);
    expect(response.status).toBe(413);
    expect(cancelled).toBe(true);
    expect(pulled).toBeLessThanOrEqual(9);
  });
});
