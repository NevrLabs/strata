import { describe, expect, it } from 'vitest';

import { applyProjects, listProjects } from '../../src/store/projects';
import { allRows, exec } from '../archive';
import { operator } from './fixtures';

const rejection = async (run: Promise<unknown>): Promise<Error> => {
  try {
    await run;
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
  throw new Error('expected rejection');
};

const idOf = async (slug: string): Promise<number> => {
  const project = (await listProjects()).find((row) => row.slug === slug);
  if (!project) throw new Error(`no project ${slug}`);
  return project.id;
};

// L10 is an invariant of the database (0011), not a lookup before a write: each
// refusal below happens inside the statement it guards, so a projection change
// cannot slip between a store's check and its batch. This file loads no seed:
// the seed drops the page guard to model a row the reads must still hide (K2).
describe('the namespace invariant (N1, L10, K14)', () => {
  it('a page cannot be written, or moved, under a project its path does not name', async () => {
    await applyProjects(operator(), [{ slug: 'root' }, { slug: 'inv' }]);
    const root = await idOf('root');
    const inv = await idOf('inv');

    const wrong = await rejection(
      exec(`INSERT INTO pages (project_id, path, title, status, source) VALUES (?, '/inv/x', 'Wrong', 'draft', 'web')`, root),
    );
    expect(wrong.message).toMatch(/another project/);
    expect(await allRows('SELECT id FROM pages WHERE path = ?', '/inv/x')).toEqual([]);

    await exec(`INSERT INTO pages (project_id, path, title, status, source) VALUES (?, '/inv/y', 'Right', 'draft', 'web')`, inv);
    expect(await allRows('SELECT id FROM pages WHERE path = ?', '/inv/y')).toHaveLength(1);

    const moved = await rejection(exec(`UPDATE pages SET path = '/elsewhere' WHERE path = '/inv/y'`));
    expect(moved.message).toMatch(/another project/);
    expect((await allRows<{ path: string }>('SELECT path FROM pages WHERE path = ?', '/inv/y'))).toHaveLength(1);

    // The same guard on the project column: re-owning the page for root is refused.
    const reowned = await rejection(exec(`UPDATE pages SET project_id = ? WHERE path = '/inv/y'`, root));
    expect(reowned.message).toMatch(/another project/);
  });

  it('a new or renamed project cannot take a path that already has pages; one that owns its pages still upserts', async () => {
    await applyProjects(operator(), [{ slug: 'root' }, { slug: 'inv' }]);
    const root = await idOf('root');
    const inv = await idOf('inv');
    await exec(`INSERT OR IGNORE INTO pages (id, project_id, path, title, status, source) VALUES (700, ?, '/inv/y', 'Right', 'draft', 'web')`, inv);
    await exec(`INSERT INTO pages (project_id, path, title, status, source) VALUES (?, '/notes/x', 'Note', 'draft', 'web')`, root);

    const capture = await rejection(exec(`INSERT INTO projects (slug, source_kind) VALUES ('notes', 'wysiwyg')`));
    expect(capture.message).toMatch(/cannot take a path/);

    // … nor away from the pages it owns: they sit under its slug (no page sits
    // under /elsewhere, so only this clause can refuse it).
    const away = await rejection(exec(`UPDATE projects SET slug = 'elsewhere' WHERE id = ?`, inv));
    expect(away.message).toMatch(/away from its own/);

    // The store's upsert of a project that already owns its pages is not a
    // capture — with a field changed, so the upsert really runs.
    const stored = await applyProjects(operator(), [
      { slug: 'root' },
      { slug: 'inv', source_kind: 'github_pull', registry_id: 'r-1', registry_version: 1 },
    ]);
    expect(stored.map((project) => project.slug)).toEqual(['root', 'inv']);
    expect(stored.find((project) => project.slug === 'inv')).toMatchObject({ source_kind: 'github_pull', registry_version: 1 });

    // … nor may a project be renamed onto pages another project owns. An owning
    // project would be refused by the clause above too, so this uses an empty
    // one — created after the store call, which deletes what it is not given.
    await exec(`INSERT INTO projects (slug, source_kind) VALUES ('spare', 'wysiwyg')`);
    const onto = await rejection(exec(`UPDATE projects SET slug = 'notes' WHERE slug = 'spare'`));
    expect(onto.message).toMatch(/cannot be renamed onto pages/);

    // A project that owns nothing may be renamed.
    await exec(`UPDATE projects SET slug = 'spare2' WHERE slug = 'spare'`);
    expect((await listProjects()).map((project) => project.slug)).toContain('spare2');
  });
});
