import { describe, expect, it } from 'vitest';

import { pageLinks, renderMarkdown, resolvePageLink } from '../../src/render/markdown';

const render = (body: string, visible: string[] = [], currentPath = '/') =>
  renderMarkdown(body, { currentPath, visible: new Set(visible) });

describe('rendering (§3, K3, K4)', () => {
  it('renders a link to a visible page and strips a link to a hidden one (K3)', () => {
    const body = 'See [the internal page](/docs/internal) and [the public page](/docs/public).';
    const { html } = render(body, ['/public']);

    expect(html).toContain('<a href="/docs/public">the public page</a>');
    expect(html).not.toContain('/docs/internal');
    expect(html).toContain('the internal page');
  });

  it('strips a link to a page that does not exist, exactly like a hidden one (K3)', () => {
    const hidden = render('[x](/docs/hidden)', []).html;
    const missing = render('[x](/docs/nope)', []).html;

    expect(hidden).toBe(missing);
    expect(hidden).not.toContain('<a');
  });

  it('leaves external links, assets and /_strata links alone', () => {
    const body = '[site](https://example.com) ![img](/logo.png) [api](/_strata/api/pages/x)';
    const { html } = render(body, []);

    expect(html).toContain('href="https://example.com"');
    expect(html).toContain('src="/logo.png"');
    expect(html).toContain('href="/_strata/api/pages/x"');
  });

  it('resolves relative links against the current page as a directory', () => {
    expect(resolvePageLink('install', '/guide')).toBe('/guide/install');
    expect(resolvePageLink('../other', '/guide/install')).toBe('/guide/other');
    expect(resolvePageLink('/docs/', '/guide')).toBe('/');
    expect(resolvePageLink('https://example.com/x', '/guide')).toBeNull();
    expect(resolvePageLink('#anchor', '/guide')).toBe('/guide');
  });

  it('collects the page paths a body links to', () => {
    const body = '[a](/docs/one) [b](./two) [c](https://example.com) [d](/logo.png)';
    expect(pageLinks(body, '/')).toEqual(['/one', '/two']);
  });

  it('writes heading ids and headings from one slugger', () => {
    const { html, headings } = render('# Title\n\n## Hello World\n\n## Hello World\n\n### `code` here');

    expect(html).toContain('<h1 id="title">');
    expect(html).toContain('<h2 id="hello-world">');
    expect(html).toContain('<h2 id="hello-world-1">');
    expect(headings).toEqual([
      { depth: 1, slug: 'title', text: 'Title' },
      { depth: 2, slug: 'hello-world', text: 'Hello World' },
      { depth: 2, slug: 'hello-world-1', text: 'Hello World' },
      { depth: 3, slug: 'code-here', text: '`code` here' },
    ]);
  });

  it('enables tables and strikethrough', () => {
    const { html } = render('| a | b |\n| - | - |\n| 1 | 2 |\n\n~~gone~~');

    expect(html).toContain('<table>');
    expect(html).toContain('<s>gone</s>');
  });

  it('keeps a hostile corpus inert (K4)', () => {
    const hostile = [
      '<script>alert(1)</script>',
      '<img src=x onerror=alert(1)>',
      '[click](javascript:alert(1))',
      '[data](data:text/html;base64,PHNjcmlwdD4=)',
      '```mermaid\nclick a "javascript:alert(1)"\n%%{init: {"securityLevel":"loose"}}%%\n```',
      '<a href="/_strata/admin/import">x</a>',
    ].join('\n\n');

    const { html } = render(hostile, []);

    // Nothing from the corpus becomes markup; it survives only as escaped text.
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/<img/i);
    expect(html).not.toMatch(/href="(?:javascript|data):/i);
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('<code');
  });
});
