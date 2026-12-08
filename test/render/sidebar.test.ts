import { describe, expect, it } from 'vitest';

import { buildSidebar, pageUrl } from '../../src/store/sidebar';

const page = (id: number, path: string, title: string, order: number) => ({ id, path, title, order });

describe('buildSidebar (§3)', () => {
  it('maps page paths to /docs/ URLs', () => {
    expect(pageUrl('/')).toBe('/docs/');
    expect(pageUrl('/guide/install')).toBe('/docs/guide/install');
  });

  it('sorts siblings by order, then title, and keeps the root page first', () => {
    const sidebar = buildSidebar([
      page(2, '/b', 'Beta', 2),
      page(1, '/', 'Welcome', 0),
      page(3, '/a', 'Alpha', 2),
    ]);

    expect(sidebar).toEqual([
      { label: 'Welcome', link: '/docs/' },
      { label: 'Alpha', link: '/docs/a' },
      { label: 'Beta', link: '/docs/b' },
    ]);
  });

  it('groups by path segment, labelled by the index page, with the index as first link', () => {
    const sidebar = buildSidebar([
      page(1, '/guide', 'Guide', 1),
      page(2, '/guide/install', 'Install', 2),
      page(3, '/guide/deploy', 'Deploy', 1),
      page(4, '/reference', 'Reference', 2),
    ]);

    expect(sidebar).toEqual([
      {
        label: 'Guide',
        items: [
          { label: 'Guide', link: '/docs/guide' },
          { label: 'Deploy', link: '/docs/guide/deploy' },
          { label: 'Install', link: '/docs/guide/install' },
        ],
      },
      { label: 'Reference', link: '/docs/reference' },
    ]);
  });

  it('labels a group by its segment when the index page is invisible', () => {
    const sidebar = buildSidebar([page(2, '/guide/install', 'Install', 1)]);

    expect(sidebar).toEqual([
      { label: 'guide', items: [{ label: 'Install', link: '/docs/guide/install' }] },
    ]);
  });

  it('returns nothing for an empty page list', () => {
    expect(buildSidebar([])).toEqual([]);
  });
});
