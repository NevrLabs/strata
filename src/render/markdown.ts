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

/** One reference definition: its lines `[start, end)`, its label and its target. */
interface Definition {
  start: number;
  end: number;
  label: string;
  href: string;
}

/** markdown-it's parse environment, with what the twin records in it. */
interface TwinEnv {
  references?: Record<string, { title: string; href: string }>;
  definitions?: Definition[];
}

/**
 * K3 (B1): a definition's lines come from the parser's own `reference` rule, so
 * every container, title form and duplicate label is covered. The original is
 * read by the ruler's string key (a bundler may rename functions); without it
 * there is no twin rather than a twin that leaks.
 */
const referenceRule =
  mdTwin.block.ruler.__rules__.find((rule) => rule.name === 'reference')?.fn ??
  mdTwin.block.ruler.getRules('').find((rule) => rule.name === 'reference');
if (!referenceRule) throw new Error('markdown-it has no `reference` block rule: the Markdown twin cannot find definitions');

mdTwin.block.ruler.at(
  'reference',
  (state, startLine, endLine, silent) => {
    const env = state.env as TwinEnv;
    // An empty table for this one call: the rule records only the first of
    // duplicate labels, and every definition has to be seen.
    const known = env.references ?? {};
    env.references = {};
    const found = referenceRule(state, startLine, endLine, silent);
    for (const [label, reference] of Object.entries(env.references)) {
      (env.definitions ??= []).push({ start: startLine, end: state.line, label, href: reference.href });
      known[label] ??= reference;
    }
    env.references = known;
    return found;
  },
  { alt: [] },
);

/**
 * B2: where each table row starts, past its blockquote markers and list indent,
 * also from the parser. A marker there can be cell text: `table` runs before
 * `list`, so `1. a \\| b` over `---` is a table.
 */
const tableRule = mdTwin.block.ruler.__rules__.find((rule) => rule.name === 'table');
if (!tableRule) throw new Error('markdown-it has no `table` block rule: the Markdown twin cannot find rows');
const parseTable = tableRule.fn;

mdTwin.block.ruler.at(
  'table',
  (state, startLine, endLine, silent) => {
    const first = state.tokens.length;
    const found = parseTable(state, startLine, endLine, silent);
    for (const token of state.tokens.slice(first)) {
      if (token.type === 'tr_open' && token.map) {
        token.meta = { at: state.bMarks[token.map[0]]! + state.tShift[token.map[0]]! };
      }
    }
    return found;
  },
  { alt: tableRule.alt },
);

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
 * K3: the page paths a body links to or defines, so one store query can decide
 * which this reader may follow. A definition no link uses is asked about too:
 * the twin drops only those whose target is hidden. Parsing twice (here and in
 * `renderMarkdown`) costs a fraction of a millisecond and keeps both passes dumb.
 */
export function pageLinks(body: string, currentPath: string, fromIndex = false): string[] {
  const env: Record<string, unknown> = {};
  const hrefs = linkTokens(mdTwin.parse(body, env))
    .filter((token) => token.type === 'link_open')
    .map((token) => String(token.attrGet('href') ?? ''));
  for (const definition of (env as TwinEnv).definitions ?? []) hrefs.push(definition.href);
  const found = new Set<string>();
  for (const href of hrefs) {
    const path = resolvePageLink(href, currentPath, fromIndex);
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
  /** A table cell: no block syntax starts in it, and a bare `|` would end it. */
  cell?: boolean;
}

/**
 * The target a visible link is rewritten to, or `null` when its stored spelling
 * stays: on an index page a relative link resolves in the folder
 * (r5041293710), and `page.html` names the page `page`, as in the HTML (m4).
 */
const rewrittenHref = (raw: string, context: RunContext): string | null =>
  context.fromIndex || /\.html(?=$|[?#])/.test(raw)
    ? (resolvePageLinkOnce(raw, context.currentPath, context.fromIndex)?.href ?? null)
    : null;

/**
 * Does an image's alternative text hold a link or an image? Its tokens are the
 * image's own, and the HTML flattens both to text. A nested image is enough on
 * its own, so nothing deeper needs a look.
 */
const holdsLink = (tokens: Token[]): boolean =>
  tokens.some((token) => token.type === 'link_open' || holdsLink(token.children ?? []));

/**
 * The twin's parser has no `text_join`, and the renderer's alt text skips
 * `text_special`: join them here, as that rule does, nested images included.
 */
const joinSpecials = (tokens: Token[]): Token[] => {
  for (const token of tokens) {
    if (token.type === 'text_special') token.type = 'text';
    if (token.children) joinSpecials(token.children);
  }
  return tokens;
};

/**
 * One inline token's children as Markdown, after `renderMarkdown`'s decision:
 * a hidden link's open and close are skipped, leaving its text (K3). Which runs
 * are rebuilt is `markdownForReader`'s decision.
 */
function inlineMarkdown(children: Token[], context: RunContext): string {
  let out = '';
  // The literal text of the current line, while the line holds nothing else: it
  // is checked for a block marker as one string, because removing a link can
  // join `1` and `. Item` from two tokens (R5-4). `null` once markup follows.
  let line: string | null = '';
  const links: Array<{ href: string; title: string }> = [];
  const pipes = (text: string): string => (context.cell ? text.replace(/\|/g, '\\|') : text);
  const settle = (): void => {
    if (line === null) return;
    out += context.cell ? line : escapeBlockStart(line);
    line = null;
  };
  const newline = (): void => {
    settle();
    out += '\n';
    line = '';
  };
  /** Generated markup is never block-start escaped (r5041805649). */
  const markup = (text: string): void => {
    settle();
    out += text;
  };
  /** Literal text: Markdown-escaped by the caller, and never a block marker. */
  const literal = (text: string): void => {
    text.split('\n').forEach((part, index) => {
      if (index > 0) newline();
      if (line === null) out += part;
      else line += part;
    });
  };
  const target = (url: string, title: string): string => {
    const quoted = title === '' ? '' : ` "${title.replace(/[\\"&]/g, '\\$&').replace(/\n/g, '&#10;')}"`;
    return pipes(`](${destination(url)}${quoted})`);
  };
  for (const token of children) {
    if (token.hidden) {
      if (token.type === 'link_open') links.push({ href: '', title: '' });
      else if (token.type === 'link_close') links.pop();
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
        markup(pipes(codeSpan(token.content, token.markup)));
        break;
      case 'softbreak':
        newline();
        break;
      case 'hardbreak':
        markup('\\');
        newline();
        break;
      case 'strong_open':
      case 'strong_close':
      case 'em_open':
      case 'em_close':
      case 's_open':
      case 's_close':
        markup(token.markup);
        break;
      case 'link_open': {
        const raw = String(token.attrGet('href') ?? '');
        links.push({ href: rewrittenHref(raw, context) ?? raw, title: String(token.attrGet('title') ?? '') });
        markup('[');
        break;
      }
      case 'link_close': {
        const link = links.pop();
        markup(target(link?.href ?? '', link?.title ?? ''));
        break;
      }
      case 'image':
        // B3: the alternative text as the renderer emits it, so a link inside it
        // is its text. Always inline: the address is left as written, also when
        // the definition it came from was dropped.
        markup('![');
        literal(escapeMd(md.renderer.renderInlineAsText(joinSpecials(token.children ?? []), md.options, {})));
        markup(target(String(token.attrGet('src') ?? ''), String(token.attrGet('title') ?? '')));
        break;
      default:
        literal(escapeMd(token.content));
    }
  }
  settle();
  return out;
}

/**
 * Locate a block's inline run in its source span when the exact text is not
 * there: markdown-it strips decorations before the inline parser sees the run —
 * a blockquote's `>` markers, a list marker and its continuation indent. Returns the source range, or `null` when the mapping is not cheap.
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
        lineStart = false;
        first = false;
      }
      const want = content[c]!;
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
 * The definitions to take out (K3, B1), as source ranges with what stays in
 * their place: every definition whose target is hidden, used or not, duplicate
 * or not. One that serves only images stays (m3): `[t]: ./pic.png` resolves
 * under `/docs/` like a page, and an image address is left as written (design
 * §3). An image inside another's alternative text does not count. A label any
 * link uses loses its definition; `dropped` names those labels, so that an image
 * sharing one is written inline instead of left dangling.
 */
function hiddenDefinitions(
  body: string,
  lineStarts: number[],
  tokens: Token[],
  env: TwinEnv,
  context: RunContext,
): { drops: Array<{ from: number; to: number; keep: string }>; dropped: Set<string> } {
  const linked = new Set<string>();
  const imaged = new Set<string>();
  // An image inside an image's alternative text is text in the HTML, which never
  // shows its address: it keeps no definition (RV5 B1). Only images have children.
  const uses = (children: Token[], inAlt: boolean): void => {
    for (const token of children) {
      const label = (token.meta as { label?: string } | null)?.label;
      if (label !== undefined && !(inAlt && token.type === 'image')) (token.type === 'image' ? imaged : linked).add(label);
      if (token.children) uses(token.children, token.type === 'image');
    }
  };
  // The last line of the list item that opens on a line, for each such line.
  const itemEnds = new Map<number, number>();
  for (const token of tokens) {
    if (token.children) uses(token.children, false);
    if (token.type === 'list_item_open' && token.map) {
      itemEnds.set(token.map[0], Math.max(itemEnds.get(token.map[0]) ?? 0, token.map[1]));
    }
  }
  const drops: Array<{ from: number; to: number; keep: string }> = [];
  const dropped = new Set<string>();
  for (const definition of env.definitions ?? []) {
    const link = resolvePageLinkOnce(definition.href, context.currentPath, context.fromIndex);
    if (!link || context.visible.has(link.path)) continue;
    const { label, start, end } = definition;
    // Same label and same target as the one the images resolve to.
    const resolves = env.references?.[label]?.href === definition.href;
    if (resolves && imaged.has(label) && !linked.has(label)) continue;
    if (resolves) dropped.add(label);
    const from = lineStarts[start]!;
    let to = lineStarts[end] ?? body.length;
    // R5-3: a list marker goes with its definition only when the item holds
    // nothing else; otherwise the lines after it stay in their item.
    let keep = '';
    for (let line = end; line < (itemEnds.get(start) ?? 0); line += 1) {
      if (/^[\s>]*$/.test(body.slice(lineStarts[line], lineStarts[line + 1] ?? body.length))) continue;
      const prefix = body.slice(from, body.indexOf('[', from));
      keep = `${prefix}\n`;
      // A blank line after a bare marker would end the item: it goes too.
      if (/[-*+.)][ \t]*$/.test(prefix)) to = lineStarts[line]!;
      break;
    }
    drops.push({ from, to, keep });
  }
  return { drops, dropped };
}

/**
 * K3/F1: the Markdown twin's body — the page's stored Markdown with the same
 * link decision as `renderMarkdown`: a link to a page this reader may not see
 * (or that does not exist) becomes its text, so the twin never links a hidden
 * page. Every span comes from the parser, not from a second reading of the
 * source. The source stays byte for byte (line endings become `\n`, which is
 * what the parser counts) except:
 * - a definition whose target is hidden is dropped with its lines, and an image
 *   that used its label is written inline;
 * - a table row that holds `]` or a hidden or rewritten link is re-spelled from
 *   its cells, so cells past the header's count, which the HTML never shows, are
 *   dropped;
 * - a block that hides or rewrites a link, or holds an image with a link or an
 *   image in its alternative text, has its inline run rebuilt, and where the
 *   run cannot be mapped back to its source (R2-1) the block's markup is
 *   re-spelled over the block's own lines rather than returning its raw source.
 */
export function markdownForReader(
  source: string,
  options: { currentPath: string; visible: ReadonlySet<string>; fromIndex?: boolean },
): string {
  const body = source.replace(/\r\n?/g, '\n');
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

  // The definitions are in source order and the cursor only moves forward, so
  // one pointer walks them.
  const { drops, dropped } = hiddenDefinitions(body, lineStarts, tokens, env as TwinEnv, context);
  let next = 0;
  const emit = (from: number, to: number): string => {
    if (to <= from) return '';
    while (next < drops.length && drops[next]!.to <= from) next += 1;
    let out = '';
    let at = from;
    for (let index = next; index < drops.length && drops[index]!.from < to; index += 1) {
      const drop = drops[index]!;
      if (drop.from >= at) out += body.slice(at, drop.from) + drop.keep;
      at = drop.to;
    }
    return at < to ? out + body.slice(at, to) : out;
  };

  let out = '';
  let cursor = 0;
  // B2: a table row is rebuilt from its cell tokens, never found by text.
  let row: { from: number; at: number; to: number; cells: string[]; changed: boolean } | null = null;
  for (const token of tokens) {
    if (token.type === 'tr_open' && token.map) {
      const from = lineStarts[token.map[0]]!;
      const to = lineStarts[token.map[1]] ?? body.length;
      row = { from, at: (token.meta as { at: number }).at, to, cells: [], changed: false };
    }
    if (token.type === 'tr_close' && row) {
      const stored = body.slice(row.from, row.to);
      // A link needs a `]`, also in an overflow cell, which has no token.
      if (row.changed || stored.includes(']')) {
        out += emit(cursor, row.at) + `| ${row.cells.join(' | ')} |${stored.endsWith('\n') ? '\n' : ''}`;
        cursor = row.to;
      }
      row = null;
    }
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
    // r5041805679, m4, B3: a run is also rebuilt for a visible link whose
    // target is rewritten, and for an image whose alternative text holds a link
    // or an image, or whose definition was dropped.
    const needsRebuild =
      hidden ||
      children.some((child) =>
        child.type === 'link_open'
          ? rewrittenHref(String(child.attrGet('href') ?? ''), context) !== null
          : child.type === 'image' &&
            (holdsLink(child.children ?? []) || dropped.has((child.meta as { label?: string } | null)?.label ?? '')),
      );
    if (row) {
      row.changed ||= needsRebuild;
      row.cells.push(inlineMarkdown(children, { ...context, cell: true }));
      continue;
    }
    if (!needsRebuild) continue;
    const from = Math.max(cursor, token.map ? (lineStarts[token.map[0]] ?? cursor) : cursor);
    const to = token.map ? (lineStarts[token.map[1]] ?? body.length) : body.length;
    const rebuilt = inlineMarkdown(children, context);
    // The inline token's content is the block's own inline source; splice over
    // its occurrence in the block's lines so the rest of the source is verbatim.
    const at = body.slice(from, to).indexOf(token.content);
    if (at !== -1) {
      out += emit(cursor, from + at) + rebuilt;
      cursor = from + at + token.content.length;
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
    // run that hides a link. The last newline stays, or the next block joins.
    out += emit(cursor, from) + rebuilt + (body[to - 1] === '\n' ? '\n' : '');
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
