import { describe, expect, it } from 'vitest';

import { buildSidebar, pageUrl } from '../src/store/sidebar';

const page = (id: number, path: string, title: string, order: number) => ({ id, path, title, order });

describe('buildSidebar', () => {
  it('returns only the pages it was given, ordered by order then title', () => {
    const pages = [page(2, '/b', 'Beta', 2), page(1, '/', 'Welcome', 0), page(3, '/a', 'Alpha', 2)];

    expect(buildSidebar(pages)).toEqual([
      { label: 'Welcome', link: '/docs/' },
      { label: 'Alpha', link: '/docs/a' },
      { label: 'Beta', link: '/docs/b' },
    ]);
    expect(buildSidebar([])).toEqual([]);
  });

  it('maps page paths to /docs/ URLs', () => {
    expect(pageUrl('/')).toBe('/docs/');
    expect(pageUrl('/guide/install')).toBe('/docs/guide/install');
  });
});
