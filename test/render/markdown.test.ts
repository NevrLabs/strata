import { describe, expect, it } from 'vitest';

import { isIndexSource, markdownForReader, pageLinks, renderMarkdown, resolvePageLink } from '../../src/render/markdown';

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

  it('resolves a relative link against the URL the browser uses (F8)', () => {
    // '/guide' is served at '/docs/guide' (the sidebar's form, no trailing slash).
    expect(resolvePageLink('install', '/guide')).toBe('/install');
    expect(new URL('install', 'https://wiki.test/docs/guide').pathname).toBe('/docs/install');
    // The page URL has no trailing slash, so the last segment is not a directory.
    expect(resolvePageLink('./other', '/guide/install')).toBe('/guide/other');
    expect(resolvePageLink('../other', '/guide/install')).toBe('/other');
    expect(resolvePageLink('/docs/', '/guide')).toBe('/');
    expect(resolvePageLink('https://example.com/x', '/guide')).toBeNull();
    expect(resolvePageLink('#anchor', '/guide')).toBe('/guide');
    // Percent-encoded segments are decoded before the lookup.
    expect(resolvePageLink('/docs/caf%C3%A9', '/guide')).toBe('/café');
  });

  it('emits the resolved href, so both URL spellings open the same page (F8)', () => {
    const { html } = render('[i](install)', ['/install'], '/guide');
    const href = html.match(/href="([^"]+)"/)?.[1];
    expect(href).toBe('/docs/install');
    // The emitted href is absolute, so the browser lands on the page the
    // visibility decision was made for, whichever spelling it arrived at.
    for (const base of ['https://wiki.test/docs/guide', 'https://wiki.test/docs/guide/']) {
      expect(new URL(href as string, base).pathname).toBe('/docs/install');
    }
    // The raw relative href did not: at '/docs/guide/' it opened a different page.
    expect(new URL('install', 'https://wiki.test/docs/guide/').pathname).toBe('/docs/guide/install');

    // Query and fragment survive the rewrite.
    expect(render('[i](install?x=1#top)', ['/install'], '/guide').html).toContain('href="/docs/install?x=1#top"');
  });

  it('re-encodes the resolved path, so the browser opens the page that was checked (R-P5A m1)', () => {
    const href = render('[x](/docs/a%3Fb)', ['/a?b']).html.match(/href="([^"]+)"/)?.[1];
    expect(href).toBe('/docs/a%3Fb');
    expect(decodeURIComponent(new URL(href as string, 'https://wiki.test').pathname)).toBe('/docs/a?b');
  });

  it('strips a hidden target on the same resolution (F8)', () => {
    // A hidden target is stripped on the same resolution.
    expect(render('[i](install)', [], '/guide').html).not.toContain('<a');
  });

  it("resolves a repository's `.md` links like Starlight's `.html` links (P9)", () => {
    // A synced repository links its files: `./adr/001.md`, and `index.md` is its folder.
    expect(resolvePageLink('./adr/001.md', '/architecture')).toBe('/adr/001');
    expect(resolvePageLink('./adr/index.md', '/architecture')).toBe('/adr');
    expect(resolvePageLink('./adr/index.md#setup', '/architecture')).toBe('/adr');
    expect(resolvePageLink('./README.md', '/')).toBe('/README');
    expect(render('[a](./adr/001.md)', ['/adr/001'], '/architecture').html).toContain('href="/docs/adr/001"');
    // The same rule as any other link: a hidden page and a missing one are plain text, alike.
    const hidden = render('[a](./adr/001.md)', [], '/architecture').html;
    expect(hidden).toBe(render('[a](./adr/nope.md)', [], '/architecture').html);
    expect(hidden).not.toContain('<a');
    // Both spellings of one page are collected once.
    expect(pageLinks('[a](./adr/001.md) [b](./adr/001.html)', '/architecture')).toEqual(['/adr/001']);
    // One suffix is removed, never two: `a.html.md` is the page `/a.html`.
    expect(resolvePageLink('./a.html.md', '/')).toBe('/a.html');
  });

  it("starts an index page's links inside its folder (P10)", () => {
    // `/warden/architecture` is the file `warden/architecture/index.md`: its
    // relative links sit next to that file, inside the folder.
    expect(isIndexSource('warden/architecture/index.md')).toBe(true);
    expect(isIndexSource('docs/architecture.md')).toBe(false);
    expect(isIndexSource(null)).toBe(false);
    expect(resolvePageLink('../reference/x.md', '/warden/architecture', true)).toBe('/warden/reference/x');
    expect(resolvePageLink('./overview.md', '/warden', true)).toBe('/warden/overview');
    // As a plain file the same links would leave the folder.
    expect(resolvePageLink('../reference/x.md', '/warden/architecture')).toBe('/reference/x');
    expect(resolvePageLink('./overview.md', '/warden')).toBe('/overview');
    // The visibility check and the emitted href use that one resolution.
    expect(pageLinks('[a](./one.md) [b](../two.md)', '/warden/architecture', true)).toEqual([
      '/warden/architecture/one',
      '/warden/two',
    ]);
    const { html } = renderMarkdown('[a](./one.md)', {
      currentPath: '/warden/architecture',
      visible: new Set(['/warden/architecture/one']),
      fromIndex: true,
    });
    expect(html).toContain('href="/docs/warden/architecture/one"');
    expect(renderMarkdown('[a](./one.md)', { currentPath: '/warden/architecture', visible: new Set(), fromIndex: true }).html)
      .not.toContain('<a');
    // The whole docs space is served with its slash already.
    expect(resolvePageLink('./overview.md', '/', true)).toBe('/overview');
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

type RenderOptions = Parameters<typeof renderMarkdown>[1];
const renderTitled = (body: string, title: string) =>
  renderMarkdown(body, { currentPath: '/', visible: new Set<string>(), title } as RenderOptions);

describe('one title: a leading body h1 equal to the page title (Handbook)', () => {
  it('replaces the heading with its anchor and leaves it out of headings', () => {
    const { html, headings } = renderTitled('# Welcome\n\nText', 'Welcome');

    expect(html).not.toContain('<h1');
    expect(html).toContain('<span id="welcome"></span>');
    expect(html).toContain('<p>Text</p>');
    expect(headings).toEqual([]);
  });

  it('keeps the slug reserved for a later heading of the same text', () => {
    const { html, headings } = renderTitled('# Welcome\n\n## Welcome', 'Welcome');

    expect(html).toContain('<span id="welcome"></span>');
    expect(html).toContain('<h2 id="welcome-1">Welcome</h2>');
    expect(headings).toEqual([{ depth: 2, slug: 'welcome-1', text: 'Welcome' }]);
  });

  it('keeps an h1 whose text differs from the page title', () => {
    const { html, headings } = renderTitled('# Welcome\n\nText', 'Other');

    expect(html).toContain('<h1 id="welcome">Welcome</h1>');
    expect(headings).toEqual([{ depth: 1, slug: 'welcome', text: 'Welcome' }]);
  });

  it('keeps a leading h1 when no title is passed (the preview path)', () => {
    expect(render('# Welcome\n\nText').html).toContain('<h1 id="welcome">Welcome</h1>');
  });

  it('keeps an h1 that is not the first block', () => {
    const { html, headings } = renderTitled('Intro\n\n# Welcome', 'Welcome');

    expect(html).toContain('<h1 id="welcome">Welcome</h1>');
    expect(headings).toEqual([{ depth: 1, slug: 'welcome', text: 'Welcome' }]);
  });

  it('compares the visible text, so a formatted heading is still the duplicate', () => {
    const { html, headings } = renderTitled('# *Welcome*\n\n## Welcome', 'Welcome');

    expect(html).not.toContain('<h1');
    expect(html).toContain('<span id="welcome"></span>');
    expect(html).toContain('<h2 id="welcome-1">Welcome</h2>');
    expect(headings).toEqual([{ depth: 2, slug: 'welcome-1', text: 'Welcome' }]);
  });

  it('keeps the id the heading had, from its source, when the source carries an entity', () => {
    const { html, headings } = renderTitled('# A &amp; B\n\nText', 'A & B');

    expect(html).not.toContain('<h1');
    expect(html).toContain('<span id="a-amp-b"></span>');
    expect(headings).toEqual([]);
  });

  it('K4: the anchor holds only the slug when the matching title is itself markup', () => {
    const hostile = '"><img src=x onerror=alert(1)>';
    const { html } = renderTitled(`# ${hostile}\n\nText`, hostile);

    expect(html).not.toContain('<h1');
    expect(html).not.toContain('<img');
    expect(html.match(/<span id="([^"]*)"><\/span>/)?.[1]).toMatch(/^[\p{L}\p{N}_-]+$/u);
  });

  it('never treats a heading that carries an image as the duplicate: the image is content the title cannot repeat', () => {
    const { html, headings } = renderTitled('# ![Welcome](/logo.png)\n\nText', 'Welcome');

    expect(html).toContain('<h1');
    expect(html).toContain('<img src="/logo.png"');
    expect(headings.map((heading) => heading.depth)).toEqual([1]);
  });

  it('keeps a heading whose image sits beside the title text', () => {
    const { html } = renderTitled('# ![Logo](/logo.png) Welcome\n\nText', 'Welcome');

    expect(html).toContain('<h1');
    expect(html).toContain('<img src="/logo.png"');
  });

  it('reads a soft line break inside the heading as the space it displays as', () => {
    const { html, headings } = renderTitled('Welcome\nto Strata\n=========\n\nText', 'Welcome to Strata');

    expect(html).not.toContain('<h1');
    expect(html).toContain('<span id="welcome-to-strata"></span>');
    expect(headings).toEqual([]);
  });
});

describe('tables keep a scroll box under the theme', () => {
  it('wraps a table, so a wide one scrolls inside the article instead of overflowing it', () => {
    const { html } = render('| a | b |\n| --- | --- |\n| 1 | 2 |');

    expect(html).toMatch(/^<div class="strata-table"><table>\n[\s\S]*<\/table><\/div>\n$/);
  });
});

describe('the twin body (F1)', () => {
  it('emits the checked target for a visible relative link on an index page (r5041293710, r5041805679)', () => {
    const visible = new Set(['/guide', '/guide/public']);
    const alone = markdownForReader('See [the public page](./public).', {
      currentPath: '/guide',
      visible,
      fromIndex: true,
    });
    expect(alone).toContain('/docs/guide/public');
    expect(alone).not.toContain('./public');

    const withHidden = markdownForReader('See [the public page](./public) and [the internal page](/docs/internal).', {
      currentPath: '/guide',
      visible,
      fromIndex: true,
    });
    expect(withHidden).toContain('/docs/guide/public');
    expect(withHidden).not.toContain('./public');
    expect(withHidden).not.toContain('/docs/internal');
  });
});
