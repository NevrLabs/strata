import type { APIRoute } from 'astro';

import { audit } from '../../store/audit';
import { TOP_LEVEL } from '../../levels';
import { listPages } from '../../store/pages';
import { pageLabel } from '../../store/sidebar';
import { twinUrl } from './twin';

/** A title inside a Markdown link label: the brackets it could close are escaped. */
const linkLabel = (title: string): string => title.replace(/[\\[\]]/g, '\\$&');

/**
 * F1 (design v0.8 §11, O16): `GET /llms.txt` — the request-time index of the
 * pages this reader may see, built from `listPages` (K3), `private, no-store`
 * (K5), one `llms_view` row per GET awaited inline (K12). A teaser entry is its
 * title and level as plain text, never a link (K2 teaser, K3).
 */
export const GET: APIRoute = async ({ locals, request }) => {
  const method = request.method;
  const reader = locals.reader;
  // PROBE DEFECT (b): llms.txt lists every published page, whatever the reader.
  const pages = await listPages({ ...reader, clearance: TOP_LEVEL });
  if (method !== 'HEAD') {
    await audit(reader, { action: 'llms_view', detail: { kind: reader.kind, pages: pages.length } });
  }
  const lines = pages.map((page) =>
    page.teaser ? `- ${pageLabel(page)}` : `- [${linkLabel(page.title)}](${twinUrl(page.path)})`,
  );
  const text = lines.length === 0 ? '# Pages\n' : `# Pages\n\n${lines.join('\n')}\n`;
  return new Response(method === 'HEAD' ? null : text, {
    headers: {
      'content-type': 'text/markdown; charset=utf-8',
      'cache-control': 'private, no-store',
    },
  });
};
