import { describe, expect, it } from 'vitest';

import { listAudit } from '../../src/store/audit';
import { importPages } from '../../src/store/import';
import { getPage } from '../../src/store/pages';
import {
  applyProjects,
  getSite,
  listProjects,
  matchProject,
  ProjectError,
  projectForPath,
  restrictedMode,
} from '../../src/store/projects';
import { operator } from './fixtures';

const slugs = async (): Promise<string[]> => (await listProjects()).map((project) => project.slug);

const projectionAudits = async (slug: string) =>
  (await listAudit(operator(), 500)).filter(
    (row) => row.action === 'project_project' && (row.detail_json ?? '').includes(`"${slug}"`),
  );

const failure = async (run: Promise<unknown>): Promise<ProjectError> => {
  try {
    await run;
  } catch (error) {
    if (error instanceof ProjectError) return error;
    throw error;
  }
  throw new Error('expected ProjectError');
};

describe('projects and the site row (N1, L10, A3, A4)', () => {
  it('the migration creates the root project and one site row with defaults', async () => {
    const projects = await listProjects();
    expect(projects[0]).toMatchObject({ slug: 'root' });
    expect(projects[0].id).toBe(1);
    expect(await projectForPath('/anything')).toMatchObject({ slug: 'root' });
    const site = await getSite();
    expect(site).toMatchObject({
      id: 1,
      registry_site_id: null,
      restricted_mode: 'hidden',
      home: null,
      publishing_build_id: null,
    });
    expect(site?.generation).toBeGreaterThanOrEqual(1);
    expect(await restrictedMode()).toBe('hidden');
  });

  it('L10 assigns a path to the project with the matching prefix, at a segment boundary, root last', async () => {
    await applyProjects(operator(), [
      { slug: 'root' },
      { slug: 'a' },
      { slug: 'ab' },
      { slug: 'docs' },
    ]);
    expect((await projectForPath('/a/x'))?.slug).toBe('a');
    expect((await projectForPath('/a'))?.slug).toBe('a');
    expect((await projectForPath('/a/'))?.slug).toBe('a');
    expect((await projectForPath('/ab/x'))?.slug).toBe('ab');
    expect((await projectForPath('/abx'))?.slug).toBe('root');
    expect((await projectForPath('/docs/y'))?.slug).toBe('docs');
    expect((await projectForPath('/b/x'))?.slug).toBe('root');
    const all = await listProjects();
    expect(matchProject(all, '/a/b/c')?.slug).toBe('a');
  });

  it('upserts by slug and writes one project_project audit row per changed project', async () => {
    const before = (await projectionAudits('docs')).length;
    const stored = await applyProjects(operator(), [
      { slug: 'root' },
      { slug: 'docs', source_kind: 'github_pull', registry_id: 'r-1', registry_version: 2 },
    ]);
    const docs = stored.find((project) => project.slug === 'docs');
    expect(docs).toMatchObject({
      slug: 'docs',
      source_kind: 'github_pull',
      registry_id: 'r-1',
      registry_version: 2,
    });
    expect((await projectionAudits('docs')).length).toBe(before + 1);
    expect((await projectionAudits('root')).length).toBe(0);

    // The same rows again: nothing changed, no audit row.
    await applyProjects(operator(), [
      { slug: 'root' },
      { slug: 'docs', source_kind: 'github_pull', registry_id: 'r-1', registry_version: 2 },
    ]);
    expect((await projectionAudits('docs')).length).toBe(before + 1);

    // One changed field: one more audit row.
    await applyProjects(operator(), [
      { slug: 'root' },
      { slug: 'docs', source_kind: 'github_pull', registry_id: 'r-1', registry_version: 3 },
    ]);
    expect((await projectionAudits('docs')).length).toBe(before + 2);
  });

  it('refuses a malformed body and a refused slug, naming the offender', async () => {
    const bad = await failure(applyProjects(operator(), [{ slug: '-bad' }]));
    expect(bad.status).toBe(400);
    expect(bad.message).toContain('-bad');

    const duplicate = await failure(applyProjects(operator(), [{ slug: 'dup' }, { slug: 'dup' }]));
    expect(duplicate.status).toBe(400);
    expect(duplicate.message).toContain('dup');

    const nested = await failure(applyProjects(operator(), [{ slug: 'a' }, { slug: 'a/b' }]));
    expect(nested.status).toBe(400);
    expect(nested.message).toContain('a/b');

    const notObject = await failure(applyProjects(operator(), ['nope']));
    expect(notObject.status).toBe(400);
  });

  it('refuses a submission that omits root', async () => {
    const before = await slugs();
    const error = await failure(applyProjects(operator(), [{ slug: 'solo' }]));
    expect(error.status).toBe(400);
    expect(error.message).toMatch(/root/i);
    expect(await slugs()).toEqual(before);
  });

  it('refuses a new slug that would capture pages of another project, with counts and nothing changed', async () => {
    await importPages(operator(), [{ path: '/notes/x', title: 'Notes X', level: 1, body_md: 'notes body' }]);
    const captured = await getPage(operator(), '/notes/x');
    expect(captured?.project_id).toBe(1);
    const before = await slugs();

    const refused = await failure(applyProjects(operator(), [{ slug: 'root' }, { slug: 'notes' }]));
    expect(refused.status).toBe(409);
    expect(refused.details).toMatchObject({ counts: { pages: 1, revisions: 1, attachments: 0 } });
    expect(refused.details.slugs).toEqual(['notes']);
    expect(await slugs()).toEqual(before);
    expect(await getPage(operator(), '/notes/x')).toMatchObject({ title: 'Notes X', body_md: 'notes body' });
  });

  it('refuses every slug whose segments do not match [A-Za-z0-9][A-Za-z0-9._-]* joined by single slashes', async () => {
    const existing = (await listProjects()).map((project) => ({ slug: project.slug }));
    for (const slug of ['a//b', 'a/./b', 'a/..', 'a/', '-bad', 'a/-b', 'a/_b']) {
      const error = await failure(applyProjects(operator(), [...existing, { slug }]));
      expect(error.status).toBe(400);
      expect(error.message).toContain(JSON.stringify(slug));
    }
    // A valid nested slug is accepted.
    const stored = await applyProjects(operator(), [...existing, { slug: 'team/docs' }]);
    expect(stored.map((project) => project.slug)).toContain('team/docs');
  });

  it('deletes an empty project and refuses to orphan content with counts per table', async () => {
    await applyProjects(operator(), [
      { slug: 'root' },
      { slug: 'temp' },
      { slug: 'owned' },
    ]);
    await importPages(operator(), [{ path: '/owned/x', title: 'Owned', level: 1, body_md: 'owned body' }]);
    expect((await slugs())).toContain('temp');
    expect((await slugs())).toContain('owned');

    // An owned project absent from the submission refuses the whole request.
    const refused = await failure(applyProjects(operator(), [{ slug: 'root' }, { slug: 'temp' }]));
    expect(refused.status).toBe(409);
    expect(refused.details).toMatchObject({
      counts: { pages: 1, revisions: 1, attachments: 0, sync_sources: 0 },
    });
    expect(refused.details.slugs).toContain('owned');
    expect(await slugs()).toContain('owned');
    expect((await slugs())).toContain('temp');

    // Without the owned project, the empty one is deleted and audited.
    const before = (await projectionAudits('temp')).length;
    await applyProjects(operator(), [{ slug: 'root' }, { slug: 'owned' }]);
    expect(await slugs()).not.toContain('temp');
    expect((await projectionAudits('temp')).length).toBe(before + 1);

    // The audit row for the delete carries no project id (the row is gone).
    const deletes = (await projectionAudits('temp')).filter((row) => (row.detail_json ?? '').includes('"delete"'));
    expect(deletes).toHaveLength(1);
    expect(deletes[0].project_id).toBeNull();
  });
});
