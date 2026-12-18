import MarkdownIt from 'markdown-it';

import { canonicalPath } from '../store/paths';
import { pageUrl } from '../store/sidebar';
import { createSlugger, type Heading } from './slugger';

const ALLOWED_SCHEMES = new Set(['http:', 'https:', 'mailto:']);

const ORIGIN = 'https://strata.invalid';

const md = new MarkdownIt({ html: false, linkify: false });

md.enable(['table', 'strikethrough']);

// The theme sizes a table to the article's width; a table wider than that
// scrolls inside this box instead of overflowing the article.
md.renderer.rules.table_open = () => '<div class="strata-table"><table>\n';
md.renderer.rules.table_close = () => '</table></div>\n';

type Token = ReturnType<typeof md.parse>[number];

// K4: relative links and an explicit scheme allowlist only.
md.validateLink = (url) => {
  if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) return true;
  try {
    return ALLOWED_SCHEMES.has(new URL(url).protocol);
  } catch {
    return false;
  }
};

/** Percent-encoded segments are decoded before lookup, segment by segment. */
const decodeSegments = (pathname: string): string =>
  pathname
    .split('/')
    .map((segment) => {
      try {
        return decodeURIComponent(segment);
      } catch {
        return segment;
      }
    })
    .join('/');

interface PageLink {
  /** The stored page path (what visibility is decided on). */
  path: string;
  /** The href the browser will actually use, query and fragment kept. */
  href: string;
}

/**
 * A page synced from an `index.md` is its folder (`warden/guide/index.md` is
 * `/warden/guide`), so the links inside that file start in the folder. Every
 * other page is a file next to its links. A page written on the web has no
 * source file and keeps the file rule.
 */
export const isIndexSource = (originPath: string | null | undefined): boolean =>
  /(^|\/)index\.md$/.test(originPath ?? '');

const indexBase = (currentPath: string, fromIndex: boolean): string => {
  const base = pageUrl(currentPath);
  return ORIGIN + base + (fromIndex && !base.endsWith('/') ? '/' : '');
};

/**
 * F8: one resolution per link, against the URL the browser is on — the sidebar's
 * `/docs<path>`, no trailing slash, so `install` on `/docs/guide` is `/docs/install`.
 * Both the visibility check and the emitted `href` use this one result.
 * `fromIndex` starts relative links inside the page's folder instead (P10).
 */
function resolvePageLinkOnce(href: string, currentPath: string, fromIndex = false): PageLink | null {
  let url: URL;
  try {
    url = new URL(href, indexBase(currentPath, fromIndex));
  } catch {
    return null;
  }
  if (url.origin !== ORIGIN) return null;

  // Starlight links pages (`./adr/001.html`); a synced repository links its
  // files (`./adr/001.md`), where `index.md` is the folder. Both name a page.
  // One suffix is removed, never two: `a.html.md` is the page `/a.html` (P9).
  const decoded = decodeSegments(url.pathname);
  const pathname = decoded.endsWith('.md') ? decoded.replace(/\/index\.md$/, '/').replace(/\.md$/, '') : decoded.replace(/\.html$/, '');
  if (pathname === '/docs' || pathname === '/docs/') return { path: '/', href: '/docs/' + url.search + url.hash };
  if (!pathname.startsWith('/docs/')) return null;

  const path = canonicalPath(pathname.slice('/docs'.length));
  if (path === '') return null;
  return { path, href: pageUrl(path.split('/').map(encodeURIComponent).join('/')) + url.search + url.hash };
}

/**
 * The page path an internal link points at, or `null` when the link is not a
 * reference to a stored page (external, an asset, `/_strata/…`). Stored pages are
 * served under `/docs/`, so that prefix marks the docs space.
 */
export const resolvePageLink = (href: string, currentPath: string, fromIndex = false): string | null =>
  resolvePageLinkOnce(href, currentPath, fromIndex)?.path ?? null;


const linkTokens = (tokens: Token[]): Token[] =>
  tokens.flatMap((token) => (token.type === 'inline' && token.children ? token.children : []));

/**
 * K3: the page paths a body links to, so one store query can decide which links
 * this reader may follow. Parsing twice (here and in `renderMarkdown`) costs a
 * fraction of a millisecond and keeps both passes dumb.
 */
export function pageLinks(body: string, currentPath: string, fromIndex = false): string[] {
  const found = new Set<string>();
  for (const token of linkTokens(md.parse(body, {}))) {
    if (token.type !== 'link_open') continue;
    const path = resolvePageLink(String(token.attrGet('href') ?? ''), currentPath, fromIndex);
    if (path) found.add(path);
  }
  return [...found];
}

/**
 * §3 rendering. `visible` is the set of page paths this reader may see (K3): a
 * link to anything else renders as plain text, exactly like a link to a page
 * that does not exist. `html: false` means stored Markdown can never inject
 * markup (K4).
 *
 * `title` is the page's own title, which Starlight draws above the body. A
 * leading h1 whose visible text equals it would be a second title, so it
 * becomes an empty anchor instead — unless the heading carries an image, which
 * the title cannot repeat. The fragment still resolves, the slug (from the
 * heading's source, so it is the id the heading had) stays reserved for later
 * headings, and the heading is not listed in `headings`. Any other h1 renders
 * as before.
 */
export function renderMarkdown(
  body: string,
  options: { currentPath: string; visible: ReadonlySet<string>; fromIndex?: boolean; title?: string },
): { html: string; headings: Heading[] } {
  const tokens = md.parse(body, {});
  const headings: Heading[] = [];
  const slug = createSlugger();

  const head = tokens[0];
  // The reader sees the heading's text, not its Markdown: `# *Welcome*` and
  // `# A &amp; B` are the duplicates of the titles `Welcome` and `A & B`.
  const first = tokens[1]?.type === 'inline' ? tokens[1] : undefined;
  // An image is content the title cannot repeat: a heading that carries one is
  // never the duplicate, whatever its alt text says.
  const carriesImage = first?.children?.some((token) => token.type === 'image') ?? false;
  const visible = first ? md.renderer.renderInlineAsText(first.children ?? [], md.options, {}) : '';
  // A soft line break inside the heading is a space to the reader.
  const squeeze = (text: string): string => text.trim().replace(/\s+/g, ' ');
  if (
    options.title !== undefined &&
    head?.type === 'heading_open' &&
    head.tag === 'h1' &&
    first !== undefined &&
    !carriesImage &&
    squeeze(visible) === squeeze(options.title)
  ) {
    // The id comes from the heading's source: it is the id the heading had.
    const id = slug(first.content);
    head.type = 'html_block';
    head.tag = '';
    head.nesting = 0;
    head.attrs = null;
    head.content = `<span id="${id}"></span>`;
    tokens.splice(1, 2); // the heading's inline content and closing tag
  }

  tokens.forEach((token, index) => {
    if (token.type !== 'heading_open') return;
    const inline = tokens[index + 1];
    const text = inline?.type === 'inline' ? inline.content : '';
    const id = slug(text);
    token.attrSet('id', id);
    headings.push({ depth: Number(token.tag.slice(1)), slug: id, text });
  });

  const children = linkTokens(tokens);
  for (let index = 0; index < children.length; index += 1) {
    const open = children[index];
    if (open.type !== 'link_open') continue;
    const link = resolvePageLinkOnce(String(open.attrGet('href') ?? ''), options.currentPath, options.fromIndex);
    if (!link) continue;
    if (options.visible.has(link.path)) {
      // F8: emit the href this visibility decision was made for, not the raw one.
      open.attrSet('href', link.href);
      continue;
    }
    // A hidden link and its close become `hidden`, which markdown-it's renderer
    // skips, leaving the link text in place.
    open.hidden = true;
    for (let close = index + 1; close < children.length; close += 1) {
      if (children[close].type === 'link_close') {
        children[close].hidden = true;
        index = close;
        break;
      }
    }
  }

  return { html: md.renderer.render(tokens, md.options, {}), headings };
}

const ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
};

/**
 * A search snippet (§3) is a window of stored Markdown. Render it with the same
 * markdown-it, keep an image's alternative text, strip the tags and decode what
 * the renderer escaped, so a reader sees text and not `**`, backticks or a
 * link's bare address. A window cut mid-marker may keep a stray character, and a
 * window cut inside a link may keep its address: this is clipping for display,
 * not redaction — the SQL decides what may be read (K3).
 */
export function plainText(markdown: string): string {
  return md
    .render(markdown)
    .replace(/<img\b[^>]*\balt="([^"]*)"[^>]*>/g, '$1')
    .replace(/<[^>]*>/g, '')
    .replace(/&(?:amp|lt|gt|quot|#39);/g, (entity) => ENTITIES[entity] ?? entity)
    .replace(/\s+/g, ' ')
    .trim();
}
