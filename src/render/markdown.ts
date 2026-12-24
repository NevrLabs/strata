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

/**
 * F1/R1: the twin's parser — the same link policy and tables, without
 * `text_join`: it folds every `text_special` into a decoded `text` token, and
 * the twin's rebuilt inline runs need the original markup (`&amp;`, `\|`).
 */
const mdTwin = new MarkdownIt({ html: false, linkify: false });
mdTwin.enable(['table', 'strikethrough']);
mdTwin.core.ruler.disable('text_join');
mdTwin.validateLink = md.validateLink;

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

/** A text run back in Markdown must not be re-read as markup. */
const MD_SPECIAL = /[\\`*_~[\]|]/g;
const escapeMd = (text: string): string => text.replace(MD_SPECIAL, '\\$&');

/**
 * r5041293692 / r5041805645: literal text at a line start must not become block
 * syntax — `[1. Item](hidden)` becomes `1\. Item`, `[# H](hidden)` `\# H`, also
 * on a line that removing a link exposed after a soft break. Generated markup
 * (a code span's fence) is never escaped (r5041805649).
 */
function escapeBlockStart(line: string): string {
  const lead = line.match(/^(\s*)([\s\S]*)$/);
  if (!lead) return line;
  const space = lead[1]!;
  const rest = lead[2]!;
  const marker = rest.match(/^(#{1,6}|[-*+]|\d{1,9}[.)]|>|`{3,}|~{3,}|={3,}|-{3,}|_{3,}|\|)(?=\s|$)/);
  if (!marker) return line;
  const head = marker[1]!;
  const at = /^\d/.test(head) ? head.length - 1 : 0;
  return space + rest.slice(0, at) + '\\' + rest.slice(at);
}

/** r5041293704: a destination with a space or a bracket is `<…>` or it ends the link early. */
const destination = (url: string): string =>
  /[\s()<>]/.test(url) ? `<${url.replace(/</g, '%3C').replace(/>/g, '%3E')}>` : url;

/**
 * r5041293698: a code span whose content starts or ends with a backtick needs a
 * fence longer than any run inside it and a space on each side.
 */
function codeSpan(content: string, markup: string): string {
  const longest = Math.max(0, ...(content.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(Math.max(longest + 1, markup.length));
  const pad =
    content.startsWith('`') ||
    content.endsWith('`') ||
    (content.startsWith(' ') && content.endsWith(' ') && content.trim() !== '')
      ? ' '
      : '';
  return `${fence}${pad}${content}${pad}${fence}`;
}

interface RunContext {
  currentPath: string;
  visible: ReadonlySet<string>;
  fromIndex: boolean;
}

/**
 * One inline token's children as Markdown, after `renderMarkdown`'s decision:
 * a hidden link's open and close are skipped, leaving its text (K3). Only the
 * inline runs that carried a hidden link are rebuilt; every other byte of the
 * stored source stays as it is.
 */
function inlineMarkdown(children: Token[], context: RunContext): string {
  let out = '';
  const hrefs: string[] = [];
  const atLineStart = (): boolean => out === '' || out.endsWith('\n');
  /** Literal text: Markdown-escaped, and as a block marker wherever a line starts. */
  const literal = (text: string): void => {
    const lines = text.split('\n');
    out += atLineStart() ? escapeBlockStart(lines[0]!) : lines[0]!;
    for (const line of lines.slice(1)) out += '\n' + escapeBlockStart(line);
  };
  for (const token of children) {
    if (token.hidden) {
      if (token.type === 'link_open') hrefs.push('');
      else if (token.type === 'link_close') hrefs.pop();
      continue;
    }
    switch (token.type) {
      case 'text':
        literal(escapeMd(token.content));
        break;
      case 'text_special':
        literal(token.markup);
        break;
      case 'code_inline':
        out += codeSpan(token.content, token.markup);
        break;
      case 'softbreak':
        out += '\n';
        break;
      case 'hardbreak':
        out += '\\\n';
        break;
      case 'strong_open':
      case 'strong_close':
      case 'em_open':
      case 'em_close':
      case 's_open':
      case 's_close':
        out += token.markup;
        break;
      case 'link_open': {
        const raw = String(token.attrGet('href') ?? '');
        // r5041293710: on an index page a relative link resolves against the
        // folder, so the twin emits the target it checked, not the spelling.
        const checked = context.fromIndex ? resolvePageLinkOnce(raw, context.currentPath, true) : null;
        hrefs.push(checked ? checked.href : raw);
        out += '[';
        break;
      }
      case 'link_close':
        out += `](${destination(hrefs.pop() ?? '')})`;
        break;
      case 'image':
        out += `![${escapeMd(token.content)}](${destination(String(token.attrGet('src') ?? ''))})`;
        break;
      default:
        literal(escapeMd(token.content));
    }
  }
  return out;
}

/**
 * Locate a block's inline run in its source span when the exact text is not
 * there: markdown-it strips decorations before the inline parser sees the run —
 * CRLF, a blockquote's `>` markers, a list marker and its continuation indent,
 * a table row's leading pipe — and decodes backslash escapes (`\|` in a cell).
 * Returns the source range, or `null` when the mapping is not cheap.
 */
function locateRun(body: string, from: number, to: number, content: string): { start: number; end: number } | null {
  const span = body.slice(from, to);
  const attempt = (start: number): { start: number; end: number } | null => {
    let s = start;
    let c = 0;
    let contentStart = -1;
    let lineStart = true;
    let first = start === 0;
    while (c < content.length) {
      if (s >= span.length) return null;
      if (lineStart) {
        const quote = span.slice(s).match(/^(?: {0,3}> ?)+/);
        if (quote) {
          s += quote[0].length;
          continue;
        }
        if (first) {
          const marker = span.slice(s).match(/^(?:[-*+]|\d{1,9}[.)])(?:[ \t]+|$)/);
          if (marker) {
            s += marker[0].length;
            first = false;
            continue;
          }
        }
        if ((span[s] === ' ' || span[s] === '\t') && span[s] !== content[c]) {
          s += 1;
          continue;
        }
        if (span[s] === '|' && content[c] !== '|') {
          s += 1;
          continue;
        }
        lineStart = false;
        first = false;
      }
      const want = content[c]!;
      if (span[s] === '\r' && span[s + 1] === '\n' && want !== '\r') {
        s += 1;
        continue;
      }
      if (span[s] === '\\' && s + 1 < span.length && span[s + 1] === want && want !== '\\') {
        if (c === 0) contentStart = s;
        s += 2;
        c += 1;
        continue;
      }
      if (span[s] !== want) return null;
      if (c === 0) contentStart = s;
      s += 1;
      c += 1;
      if (want === '\n') {
        lineStart = true;
        first = false;
      }
    }
    return { start: from + contentStart, end: from + s };
  };
  for (let start = 0; start < span.length; start += 1) {
    if (start === 0 || span[start - 1] === '\n') {
      const found = attempt(start);
      if (found) return found;
    }
  }
  return null;
}

/**
 * K3/F1: the Markdown twin's body — the page's stored Markdown with the same
 * link decision as `renderMarkdown`: a link to a page this reader may not see
 * (or that does not exist) becomes its text, so the twin never links a hidden
 * page. Visible links, code, tables and the rest of the source are untouched —
 * except a block that hides a link: its inline run is rebuilt, and where the
 * run cannot be mapped back to its source span (R2-1) the block's markup is
 * re-spelled over the block's own lines rather than returning its raw source.
 * A reference definition whose target is hidden is dropped with its lines.
 */
export function markdownForReader(
  body: string,
  options: { currentPath: string; visible: ReadonlySet<string>; fromIndex?: boolean },
): string {
  const env: Record<string, unknown> = {};
  const tokens = mdTwin.parse(body, env);
  const context: RunContext = {
    currentPath: options.currentPath,
    visible: options.visible,
    fromIndex: options.fromIndex ?? false,
  };
  // Line starts, so each inline run is located inside its own block's lines:
  // identical text inside a code fence is never touched.
  const lineStarts = [0];
  for (let index = 0; index < body.length; index += 1) if (body[index] === '\n') lineStarts.push(index + 1);

  // Reference definitions have no token of their own (markdown-it records them
  // in `env.references` only): a definition whose target is hidden is found by
  // its label — at a block start, inside a list item or a blockquote, with its
  // destination on the next line (R3-1) — and dropped with its continuation
  // lines. Lines inside fenced or indented code are never touched (r5041805656).
  const drops: Array<[number, number]> = [];
  const hiddenLabels = new Set<string>();
  const references = (env.references ?? {}) as Record<string, { href?: string }>;
  for (const [label, reference] of Object.entries(references)) {
    const link = resolvePageLinkOnce(String(reference.href ?? ''), options.currentPath, options.fromIndex);
    if (link && !options.visible.has(link.path)) hiddenLabels.add(label);
  }
  if (hiddenLabels.size > 0) {
    const lines = body.split('\n');
    const code: Array<[number, number]> = [];
    for (const token of tokens) {
      if ((token.type === 'fence' || token.type === 'code_block' || token.type === 'html_block') && token.map) {
        code.push([token.map[0], token.map[1]]);
      }
    }
    const inCode = (line: number): boolean => code.some(([start, end]) => line >= start && line < end);
    // MUTATION R3-2: a running offset that does not advance for the consumed
    // continuation lines.
    let offset = 0;
    for (let index = 0; index < lines.length; index += 1) {
      if (inCode(index)) continue;
      const start = offset;
      offset += lines[index]!.length + 1;
      const match = lines[index]!.match(/^[ \t]{0,3}(?:(?:>[ \t]?)|(?:[-*+]|\d{1,9}[.)])[ \t]+)*\[([^\]]+)\]:/);
      if (!match) continue;
      if (!hiddenLabels.has(match[1]!.trim().replace(/\s+/g, ' ').toUpperCase())) continue;
      let end = index + 1;
      const rest = lines[index]!.slice(match[0].length);
      // A destination on the next line, then a title (or a wrapped destination).
      if (rest.trim() === '' && end < lines.length && lines[end]!.trim() !== '') end += 1;
      while (end < lines.length && /^[ \t]+[^ \t]/.test(lines[end]!)) end += 1;
      let bytes = 0;
      for (let at = index; at < end; at += 1) bytes += lines[at]!.length + 1;
      drops.push([start, Math.min(start + bytes, body.length)]);
      index = end - 1;
    }
  }
  const emit = (from: number, to: number): string => {
    if (to <= from) return '';
    let out = '';
    let at = from;
    for (const [start, end] of drops) {
      if (end <= at) continue;
      if (start >= to) break;
      if (start > at) out += body.slice(at, Math.min(start, to));
      at = Math.max(at, Math.min(end, to));
    }
    return at < to ? out + body.slice(at, to) : out;
  };

  let out = '';
  let cursor = 0;
  for (const token of tokens) {
    if (token.type !== 'inline' || !token.children) continue;
    const children = token.children;
    let hidden = false;
    for (let index = 0; index < children.length; index += 1) {
      const open = children[index]!;
      if (open.type !== 'link_open') continue;
      const link = resolvePageLinkOnce(String(open.attrGet('href') ?? ''), options.currentPath, options.fromIndex);
      if (!link || options.visible.has(link.path)) continue;
      open.hidden = true;
      for (let close = index + 1; close < children.length; close += 1) {
        if (children[close]!.type === 'link_close') {
          children[close]!.hidden = true;
          index = close;
          break;
        }
      }
      hidden = true;
    }
    // r5041805679: on an index page a visible relative link is normalized too,
    // so a run that carries one is rebuilt even without a hidden link.
    const needsRebuild =
      hidden ||
      (context.fromIndex &&
        children.some(
          (child) =>
            child.type === 'link_open' &&
            resolvePageLinkOnce(String(child.attrGet('href') ?? ''), options.currentPath, true) !== null,
        ));
    if (!needsRebuild) continue;
    const from = Math.max(cursor, token.map ? (lineStarts[token.map[0]] ?? cursor) : cursor);
    const to = token.map ? (lineStarts[token.map[1]] ?? body.length) : body.length;
    const rebuilt = inlineMarkdown(children, context);
    // The inline token's content is the block's own inline source, in document
    // order; splice over its occurrence so the rest of the source is verbatim.
    const at = body.indexOf(token.content, from);
    if (at !== -1 && at + token.content.length <= to) {
      out += emit(cursor, at) + rebuilt;
      cursor = at + token.content.length;
      continue;
    }
    const located = locateRun(body, from, to, token.content);
    if (located) {
      out += emit(cursor, located.start) + rebuilt;
      cursor = located.end;
      continue;
    }
    // Fail-closed (R2-1): never hand back a block's raw source when it holds a
    // hidden link. The run is re-spelled over the block's own lines, so the
    // block's markup can be lost — the tradeoff the twin already accepts for a
    // run that hides a link.
    out += emit(cursor, from) + rebuilt;
    cursor = Math.max(cursor, to);
  }
  return out + emit(cursor, body.length);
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
