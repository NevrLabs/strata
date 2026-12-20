import { describe, expect, it } from 'vitest';

import { POST as importPost } from '../../src/plugin/routes/import';
import { POST as projectsPost } from '../../src/plugin/routes/projects';
import { listAudit } from '../../src/store/audit';
import { importPages } from '../../src/store/import';
import { listProjects } from '../../src/store/projects';
import { anonymousReader } from '../../src/store/types';
import { exec, failNextBatchAfter } from '../archive';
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
  return { response: await projectsPost(context), rewrites };
};

describe('POST /_strata/admin/projects (K8, K15, A3)', () => {
  it('answers the one 404 for no token, a wrong token, or an absent secret; no cookie is honoured', async () => {
    const bodies: string[] = [];
    for (const token of [undefined, 'wrong', '']) {
      const { response, rewrites } = await post([{ slug: 'root' }], token);
      expect(response.status).toBe(404);
      expect(rewrites).toEqual(['/404']);
      bodies.push(await response.text());
    }
    // The same bytes as any other operator 404 (the import route, no token).
    const { context } = fakeContext({
      reader: anonymousReader,
      method: 'POST',
      body: [],
      headers: { cookie: 'strata_session=x' },
    });
    const other = await importPost(context);
    expect(other.status).toBe(404);
    const otherBody = await other.text();
    expect(bodies.every((body) => body === otherBody)).toBe(true);
    expect((await listProjects()).map((project) => project.slug)).toEqual(['root']);
  });

  it('upserts the submitted rows and audits each changed project', async () => {
    const before = (await listAudit(operator(), 500)).filter((row) => row.action === 'project_project').length;
    const { response } = await post(
      [
        { slug: 'root' },
        { slug: 'docs', source_kind: 'github_pull', registry_id: 'r1', registry_version: 4 },
      ],
      TOKEN,
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { projects: { slug: string; source_kind: string }[] };
    expect(body.projects.find((project) => project.slug === 'docs')).toMatchObject({
      slug: 'docs',
      source_kind: 'github_pull',
    });
    const rows = (await listAudit(operator(), 500)).filter((row) => row.action === 'project_project');
    expect(rows.length).toBe(before + 1);
    expect(rows[0].detail_json).toContain('"docs"');
  });

  it('answers 400 for a malformed body or a refused slug, and 409 with counts when a project owns content', async () => {
    expect((await post({ not: 'a list' }, TOKEN)).response.status).toBe(400);
    expect((await post('nope', TOKEN)).response.status).toBe(400);
    const refused = await post([{ slug: '-bad slug' }], TOKEN);
    expect(refused.response.status).toBe(400);
    expect(await refused.response.text()).toContain('-bad slug');

    const current = (await listProjects()).map((project) => project.slug);
    await importPages(operator(), [{ path: '/docs/owned', title: 'Owned', level: 1, body_md: 'owned' }]);
    const owned = await post([{ slug: 'root' }], TOKEN);
    expect(owned.response.status).toBe(409);
    const body = (await owned.response.json()) as { counts: Record<string, number>; slugs: string[] };
    expect(body.counts).toMatchObject({ pages: 1, revisions: 1, attachments: 0, sync_sources: 0 });
    expect(body.slugs).toContain('docs');
    expect((await listProjects()).map((project) => project.slug).sort()).toEqual([...current].sort());
  });

  it('answers 400 for a body over 100 rows or over 64 KB and changes nothing', async () => {
    const current = await listProjects();
    const before = current.map((project) => project.slug);
    const kept = current.map((project) => ({ slug: project.slug }));

    const tooMany = [...kept, ...Array.from({ length: 100 }, (_, index) => ({ slug: `cap-${index}` }))];
    const rows = await post(tooMany, TOKEN);
    expect(rows.response.status).toBe(400);
    expect((await listProjects()).map((project) => project.slug)).toEqual(before);

    // Valid apart from its size: a unique slug, so only the byte limit can refuse it.
    const huge = [...kept, { slug: 'cap-huge', compiler_path: 'x'.repeat(70 * 1024) }];
    const big = await post(huge, TOKEN);
    expect(big.response.status).toBe(400);
    expect(await big.response.json()).toMatchObject({ error: 'projection body is over 65536 bytes' });
    expect((await listProjects()).map((project) => project.slug)).toEqual(before);
  });

  it('answers the same 409 when the database itself refuses the capture: a page landing after the check', async () => {
    const root = (await listProjects()).find((project) => project.slug === 'root');
    if (!root) throw new Error('the root project is missing');
    // The store checks, then batches. A page that lands under the new slug in
    // between is refused by the database (0011's projects_no_capture_insert);
    // the store answers as its check would, with the counts.
    const restore = failNextBatchAfter(
      () =>
        exec(
          `INSERT INTO pages (project_id, path, title, status, source) VALUES (?, '/notes/x', 'Note', 'draft', 'web')`,
          root.id,
        ),
      'D1_ERROR: strata: a new project cannot take a path that already has pages: SQLITE_CONSTRAINT',
    );
    try {
      // As the store is always called: the current list plus the new slug, so
      // nothing is being deleted and the batch is the only statement left.
      const current = (await listProjects()).map((project) => ({ slug: project.slug }));
      const { response } = await post([...current, { slug: 'notes' }], TOKEN);
      expect(response.status).toBe(409);
      const body = (await response.json()) as { error: string; counts: Record<string, number>; slugs: string[] };
      expect(body.error).toMatch(/"notes" would capture pages of another project/);
      expect(body.counts).toMatchObject({ pages: 1, revisions: 0, attachments: 0 });
      expect(body.slugs).toEqual(['notes']);
      expect((await listProjects()).map((project) => project.slug)).not.toContain('notes');
    } finally {
      restore();
    }
  });
});
