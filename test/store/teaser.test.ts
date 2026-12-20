import { beforeAll, describe, expect, it } from 'vitest';

import { resolveTeaser } from '../../src/plugin/teaser';
import { listAudit } from '../../src/store/audit';
import { importPages } from '../../src/store/import';
import { getTeaser, listPages, visiblePaths } from '../../src/store/pages';
import { searchPages } from '../../src/store/search';
import { anonymousReader } from '../../src/store/types';
import { archive, exec, setRestrictedMode } from '../archive';
import { operator, readerAt, seed } from './fixtures';

const auditOf = async (action: string) =>
  (await listAudit(operator(), 500)).filter((row) => row.action === action);

describe('teaser mode behind site.restricted_mode (N1, K2 teaser, K3, L7)', () => {
  // Once for the file, so any case also stands alone under `-t`.
  beforeAll(async () => {
    await seed();
  });

  it('in teaser mode a restricted page is listed with title and level only, never the body', async () => {
    await importPages(operator(), [
      { path: '/draft-teaser', title: 'Draft teaser', level: 2, draft: true, body_md: 'draft teaser body' },
    ]);
    await archive('/secret/deeper');
    await setRestrictedMode('teaser');
    try {
      const reader = readerAt(1);
      const listed = await listPages(reader);
      const byPath = new Map(listed.map((page) => [page.path, page]));
      expect(byPath.get('/internal')).toMatchObject({ title: 'Internal', level: 2, teaser: true });
      expect(byPath.get('/secret')).toMatchObject({ title: 'Secret', level: 4, teaser: true });
      expect(byPath.has('/draft')).toBe(false);
      expect(byPath.has('/draft-teaser')).toBe(false);
      expect(byPath.has('/secret/deeper')).toBe(false);

      // Search agrees: title and level only, no snippet, and body-only terms find nothing.
      const internal = await searchPages(reader, 'Internal');
      const hit = internal.find((entry) => entry.path === '/internal');
      expect(hit).toMatchObject({ title: 'Internal', level: 2, snippet: '', teaser: true });
      expect(JSON.stringify(internal)).not.toContain('Internal page.');
      expect(await searchPages(reader, 'Top secret page')).toEqual([]);
      const secret = (await searchPages(reader, 'Secret')).find((entry) => entry.path === '/secret');
      expect(secret).toMatchObject({ title: 'Secret', level: 4, snippet: '', teaser: true });

      // K3: the listing and visiblePaths agree for a level-1 reader.
      const paths = ['/', '/public', '/internal', '/secret', '/secret/deeper', '/draft', '/draft-teaser', '/nope'];
      const visible = await visiblePaths(reader, paths);
      expect([...visible].sort()).toEqual(['/', '/internal', '/public', '/secret']);
      const listedPaths = listed.map((page) => page.path).sort();
      expect(listedPaths).toEqual([...visible].sort());
    } finally {
      await setRestrictedMode('hidden');
    }
  });

  it('in hidden mode there is no teaser trace and the visibility stays today’s K2', async () => {
    await setRestrictedMode('hidden');
    const reader = readerAt(1);
    const listed = await listPages(reader);
    expect(listed.map((page) => page.path)).toEqual(['/', '/public']);
    expect(await searchPages(reader, 'Internal')).toEqual([]);
    expect([...(await visiblePaths(reader, ['/public', '/internal', '/secret']))]).toEqual(['/public']);
    expect(await getTeaser(reader, '/internal')).toBeNull();
    const before = (await auditOf('teaser_view')).length;
    expect(await resolveTeaser(reader, '/internal')).toEqual({ kind: 'miss' });
    expect((await auditOf('teaser_view')).length).toBe(before);
  });

  it('a direct teaser visit is audited on every call and refused when it cannot be audited', async () => {
    await setRestrictedMode('teaser');
    try {
      const reader = readerAt(1);
      expect(await getTeaser(reader, '/internal')).toMatchObject({ title: 'Internal', level: 2 });
      expect(await getTeaser(reader, '/public')).toBeNull();
      expect(await getTeaser(reader, '/nope')).toBeNull();

      const before = (await auditOf('teaser_view')).length;
      const first = await resolveTeaser(reader, '/internal');
      expect(first.kind).toBe('teaser');
      expect((await auditOf('teaser_view')).length).toBe(before + 1);
      // HEAD takes the same branch: one more row.
      const second = await resolveTeaser(reader, '/internal');
      expect(second.kind).toBe('teaser');
      const rows = await auditOf('teaser_view');
      expect(rows.length).toBe(before + 2);
      expect(rows[0]).toMatchObject({ actor_sub: 'reader', to_level: 2 });

      // An unauditable teaser read is refused (K12 fail closed).
      await exec(
        `CREATE TRIGGER test_fail_teaser BEFORE INSERT ON audit
         WHEN NEW.action = 'teaser_view'
         BEGIN SELECT RAISE(ABORT, 'audit insert refused'); END`,
      );
      try {
        expect(await resolveTeaser(reader, '/internal')).toEqual({ kind: 'miss' });
        expect((await auditOf('teaser_view')).length).toBe(before + 2);
      } finally {
        await exec('DROP TRIGGER test_fail_teaser');
      }

      // Anonymous visitors are audited as anonymous.
      const anonymousVisit = await resolveTeaser(anonymousReader, '/internal');
      expect(anonymousVisit.kind).toBe('teaser');
      const after = await auditOf('teaser_view');
      expect(after.length).toBe(before + 3);
      expect(after[0].actor_sub).toBe('anonymous');
    } finally {
      await setRestrictedMode('hidden');
    }
  });
});
