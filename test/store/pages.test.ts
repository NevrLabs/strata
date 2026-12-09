import { describe, expect, it } from 'vitest';

import { getPage, listPages, visiblePaths } from '../../src/store/pages';
import { anonymousReader } from '../../src/store/types';
import { readerAt, seed, writer } from './fixtures';

describe('page visibility (§2, K1)', () => {
  it('shows an anonymous reader only published pages at level 1', async () => {
    await seed();

    expect((await getPage(anonymousReader, '/'))?.title).toBe('Welcome');
    expect(await getPage(anonymousReader, '/internal')).toBeNull();
    expect(await getPage(anonymousReader, '/secret')).toBeNull();
    expect(await getPage(anonymousReader, '/draft')).toBeNull();

    const paths = (await listPages(anonymousReader)).map((page) => page.path);
    expect(paths).toEqual(['/', '/public']);
  });

  it('hides a level-N page from clearance N-1 and shows it at N', async () => {
    await seed();

    expect(await getPage(readerAt(1), '/internal')).toBeNull();
    expect((await getPage(readerAt(2), '/internal'))?.body_md).toBe('Internal page.');
    expect(await getPage(readerAt(3), '/secret')).toBeNull();
    expect((await getPage(readerAt(4), '/secret'))?.title).toBe('Secret');
  });

  it('shows unpublished heads to page:write readers only', async () => {
    await seed();

    expect(await getPage(writer(1), '/draft')).toMatchObject({ status: 'draft', title: 'Draft' });
    // A hidden page and a missing one answer the same nothing (K2).
    expect(await getPage(writer(1), '/draft-does-not-exist')).toBeNull();
    // A writer still cannot cross their own clearance.
    expect(await getPage(writer(1), '/internal')).toBeNull();
    expect((await listPages(writer(2))).map((page) => page.path)).toContain('/draft');
    expect((await listPages(anonymousReader)).map((page) => page.path)).not.toContain('/draft');
  });

  it('answers visiblePaths for exactly the visible subset (K3)', async () => {
    await seed();

    const visible = await visiblePaths(readerAt(2), ['/public', '/internal', '/secret', '/nope']);
    expect([...visible].sort()).toEqual(['/internal', '/public']);
  });

  it('handles a page with more links than D1 has bind slots (150)', async () => {
    await seed();
    const many = [...Array.from({ length: 149 }, (_, index) => `/missing/${index}`), '/public'];
    expect([...(await visiblePaths(anonymousReader, many))]).toEqual(['/public']);
  });
});
