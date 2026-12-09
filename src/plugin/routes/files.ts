import type { APIRoute } from 'astro';

import { readAttachment } from '../../store/attachments';
import { parseId } from '../http';

/**
 * K10: these types may render inline; everything else, pdf included, is a
 * download (F14: Chromium will not run its PDF viewer under `CSP: sandbox`).
 */
const INLINE = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

/** ASCII fallback plus RFC 5987 `filename*`, so a non-Latin-1 key never makes `Headers` throw. */
const filename = (key: string): string => {
  const name = key.split('/').pop() || 'file';
  return `filename="${name.replace(/[^\x20-\x7e]|["\\]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`;
};

/**
 * §6 attachments: streamed from R2 under the K10 headers, after the §2
 * attachment rule (K13). Anything else is the one 404 renderer.
 */
export const GET: APIRoute = async ({ params, locals, request, rewrite }) => {
  const id = parseId(params.id);
  const download = id === null ? null : await readAttachment(locals.reader, id);
  if (!download) return rewrite('/404');

  const { attachment, body } = download;
  const disposition = INLINE.has(attachment.sniffed_type) ? 'inline' : 'attachment';
  return new Response(request.method === 'HEAD' ? null : body.body, {
    headers: {
      // Only allowlisted types keep their type, so a stored script is never same-origin script (F9).
      'content-type': disposition === 'inline' ? attachment.sniffed_type : 'application/octet-stream',
      'content-disposition': `${disposition}; ${filename(attachment.r2_key)}`,
      'content-length': String(body.size),
      'content-security-policy': "sandbox; default-src 'none'",
      'x-content-type-options': 'nosniff',
      'cache-control': 'private, no-store',
    },
  });
};
