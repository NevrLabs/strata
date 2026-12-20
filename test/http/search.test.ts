import { describe, expect, it } from 'vitest';

import { GET } from '../../src/plugin/routes/search';
import { listAudit } from '../../src/store/audit';
import { importPages } from '../../src/store/import';
import { setRestrictedMode } from '../archive';
import { operator, readerAt, seed, TOP } from '../store/fixtures';
import { fakeContext } from './context';

const call = async (q: string, reader = readerAt(1), method = 'GET') => {
  const { context } = fakeContext({
    reader,
    url: `https://strata.test/_strata/search?q=${encodeURIComponent(q)}`,
    method,
  });
  return GET(context);
};

const reads = async () => (await listAudit(operator(), 100)).filter((row) => row.action === 'read').length;

describe('search read audit (N7, K12)', () => {
  it('audits a top-level hit and nothing for lower levels', async () => {
    await seed();
    await importPages(operator(), [
      { path: '/top-search', title: 'Top search', level: TOP, body_md: 'platypus lives here' },
    ]);

    // Lower-level hits only: "page" matches '/', '/public' and '/internal' at clearance 2.
    expect((await call('page', readerAt(2))).status).toBe(200);
    expect(await reads()).toBe(0);

    // One top-level hit at the top clearance writes exactly one row.
    expect((await call('platypus', readerAt(TOP))).status).toBe(200);
    expect(await reads()).toBe(1);

    // The row says it was a search snippet, so it can be told from a page view
    // (R-P5A m4).
    // The log is newest first.
    const rows = await listAudit(operator(), 100);
    expect(JSON.parse(rows.filter((row) => row.action === 'read')[0]!.detail_json!)).toEqual({
      kind: 'user',
      via: 'search',
    });

    // HEAD sends no snippet: not a read.
    await call('platypus', readerAt(TOP), 'HEAD');
    expect(await reads()).toBe(1);
  });

  it('a teaser hit writes no read row while a visible hit still writes one (K2 teaser, K3, K12)', async () => {
    await seed();
    await importPages(operator(), [
      { path: '/teaser-search', title: 'Teaser search', level: TOP, body_md: 'teaser search body' },
    ]);
    await setRestrictedMode('teaser');
    try {
      const before = await reads();

      // A teaser hit carries title and level only; the reader saw no body.
      const teaser = await call('Teaser search', readerAt(1));
      expect(teaser.status).toBe(200);
      const teaserHits = (await teaser.json()) as { path: string; teaser?: boolean }[];
      expect(teaserHits.find((hit) => hit.path === '/teaser-search')).toMatchObject({ teaser: true });
      expect(await reads()).toBe(before);

      // The same page is a visible hit with a snippet at the top clearance.
      const visible = await call('Teaser search', readerAt(TOP));
      expect(visible.status).toBe(200);
      expect(await reads()).toBe(before + 1);
    } finally {
      await setRestrictedMode('hidden');
    }
  });
});
