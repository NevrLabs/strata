import { describe, expect, it } from 'vitest';

import { getPage } from '../../src/store/pages';
import { listRevisions } from '../../src/store/revisions';
import { editorTarget, saveRevision } from '../../src/store/write';
import { operator, seed, writer } from '../store/fixtures';

/**
 * The history route (`history.astro`) shows exactly these two calls: the page,
 * then its visible revisions. This is the route's data contract, so the K2/K3
 * rule is testable without a rendered page.
 */
describe('history (§2)', () => {
  it('lists only revisions at or below the reader’s clearance, with no hidden counter', async () => {
    await seed();
    const page = await getPage(operator(), '/public');

    // Three more revisions: level 1 and 2 are within a clearance-2 writer's
    // reach, level 4 is not.
    for (const level of [1, 2, 4]) {
      const head = await editorTarget(operator(), '/public');
      await saveRevision(operator(), {
        path: '/public',
        title: `Public @${level}`,
        level,
        order: 1,
        description: '',
        body_md: `body at ${level}`,
        base_revision_id: head!.head_revision_id,
      });
    }

    const revisions = await listRevisions(writer(2), page!.id);
    // The published revision (level 1) plus the saves at 1 and 2; the level-4
    // revision is simply absent — the payload carries no count or gap marker.
    expect(revisions).toHaveLength(3);
    expect(revisions.every((revision) => revision.level <= 2)).toBe(true);
    expect([...new Set(revisions.map((revision) => revision.level))]).toEqual([2, 1]);

    // The page itself stays visible: its published revision is still level 1.
    const visiblePage = await getPage(writer(2), '/public');
    expect(visiblePage?.level).toBe(1);
  });

  it('shows a reader without page:write only the published revision', async () => {
    await seed();
    const page = await getPage(operator(), '/public');
    await saveRevision(operator(), {
      path: '/public',
      title: 'Public',
      level: 1,
      order: 1,
      description: '',
      body_md: 'draft only',
      base_revision_id: page!.revision_id,
    });

    const published = await getPage(writer(1), '/public');
    const revisions = await listRevisions({ kind: 'user', sub: 'reader', clearance: 4, perms: [] }, page!.id);
    expect(revisions.map((revision) => revision.id)).toEqual([page!.revision_id]);
    expect(published!.revision_id).toBe(page!.revision_id);
  });
});
