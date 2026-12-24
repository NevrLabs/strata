import type { APIRoute } from 'astro';

import { isIndexSource, markdownForReader, pageLinks } from '../../render/markdown';
import { getPage, visiblePaths } from '../../store/pages';
import { canonicalPath } from '../../store/paths';
import { pageUrl } from '../../store/sidebar';
import { anonymousReader, type Reader } from '../../store/types';
import { auditTopRead } from '../http';

/**
 * The twin's URL for a page path: its HTML URL with `.md` (`/docs/` → `/docs/.md`).
 * Each segment is percent-encoded as the HTML href is, parentheses included, so
 * the Markdown link destination stays well-formed (R3).
 */
export const twinUrl = (path: string): string => {
  if (path === '/') return '/docs/.md';
  const encoded = path
    .split('/')
    .map((segment) => encodeURIComponent(segment).replace(/[()]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`))
    .join('/');
  return `/docs${encoded}.md`;
};

/**
 * F1 (design v0.8 §11, O16): the Markdown twin — the page's stored `body_md`
 * behind a small frontmatter, exactly as hidden as its HTML (K2): the same
 * Reader, the same `getPage` visibility query, the same canonicalisation, the
 * one 404 renderer for hidden and missing, `private, no-store` (K5), the same
 * read audit (K12), and the twin is the cookie surface only (K7, P4).
 */
export const GET: APIRoute = async ({ params, locals, request, rewrite, url }) => {
  const method = request.method;
  // K7/P4: a bearer is verified only inside `/_strata/api/` (`bearerScope`), so
  // an agent reader is not a reader here — the twin is anonymous for it.
  const reader: Reader = locals.reader.kind === 'agent' ? anonymousReader : locals.reader;
  // K2: canonicalised by rewriting alone, before any lookup.
  const path = canonicalPath('/' + (params.slug ?? ''));
  const page = await getPage(reader, path);
  if (!page) return rewrite('/404');

  // K3: the twin's links reuse the page's one visibility query.
  // P10: a page synced from `index.md` resolves its relative links in its folder.
  const fromIndex = isIndexSource(page.origin_path);
  const visible = await visiblePaths(reader, pageLinks(page.body_md, path, fromIndex));

  // K12: the twin's read is the page's read, awaited inline; an unauditable
  // read is refused (the throw leaves the route, as it does the HTML page).
  await auditTopRead({ ...locals, reader }, method, page);

  // A small frontmatter: title, the canonical HTML URL, and the level the HTML
  // badge shows the same reader.
  const frontmatter = [
    '---',
    `title: ${JSON.stringify(page.title)}`,
    `url: ${new URL(pageUrl(path), url.origin).href}`,
    `level: ${page.level}`,
    '---',
    '',
    '',
  ].join('\n');
  const body = markdownForReader(page.body_md, { currentPath: path, visible, fromIndex });
  return new Response(method === 'HEAD' ? null : `${frontmatter}${body}`, {
    headers: {
      'content-type': 'text/markdown; charset=utf-8',
      'cache-control': 'private, no-store',
    },
  });
};
