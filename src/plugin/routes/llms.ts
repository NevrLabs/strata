import type { APIRoute } from 'astro';

import { audit } from '../../store/audit';
import { listPages } from '../../store/pages';
import { pageLabel } from '../../store/sidebar';
import { twinUrl } from './twin';

/** A title inside a Markdown link label: line breaks become a space, the brackets it could close are escaped. */
const linkLabel = (title: string): string => title.replace(/[\r\n]+/g, ' ').replace(/[\\[\]]/g, '\\$&');

/** r5041293686: a teaser entry is plain text — one line, Markdown characters escaped, never a link. */
const plainLabel = (text: string): string => text.replace(/[\r\n]+/g, ' ').replace(/[\\`*_~[\]<>]/g, '\\$&');

/**
 * F1 (design v0.8 §11, O16): `GET /llms.txt` — the request-time index of the
 * pages this reader may see, built from `listPages` (K3), `private, no-store`
 * (K5), one `llms_view` row per GET awaited inline (K12). A teaser entry is its
 * title and level as plain text, never a link (K2 teaser, K3).
 */
export const GET: APIRoute = async ({ locals, request }) => {
  const method = request.method;
  const reader = locals.reader;
  const pages = await listPages(reader);
  if (method !== 'HEAD') {
    await audit(reader, { action: 'llms_view', detail: { kind: reader.kind, pages: pages.length } });
  }
  const lines = pages.map((page) =>
    page.teaser ? `- ${plainLabel(pageLabel(page))}` : `- [${linkLabel(page.title)}](${twinUrl(page.path)})`,
  );
  const text = lines.length === 0 ? '# Pages\n' : `# Pages\n\n${lines.join('\n')}\n`;
  return new Response(method === 'HEAD' ? null : text, {
    headers: {
      'content-type': 'text/markdown; charset=utf-8',
      'cache-control': 'private, no-store',
    },
  });
};
