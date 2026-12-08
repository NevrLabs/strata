import type { APIRoute } from 'astro';

import { readAttachment } from '../../store/attachments';

/** K10: these types may render inline; everything else is a download. */
const INLINE = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'application/pdf']);

const filename = (key: string) => (key.split('/').pop() ?? 'file').replace(/["\\\r\n]/g, '');

/**
 * §6 attachments: streamed from R2 under the K10 headers, after the §2
 * attachment rule (K13). Anything else is the one 404 renderer.
 */
export const GET: APIRoute = async ({ params, locals, request, rewrite }) => {
  const id = Number(params.id);
  const download = Number.isInteger(id) && id > 0 ? await readAttachment(locals.reader, id) : null;
  if (!download) return rewrite('/404');

  const { attachment, body } = download;
  const disposition = INLINE.has(attachment.sniffed_type) ? 'inline' : 'attachment';
  return new Response(request.method === 'HEAD' ? null : body.body, {
    headers: {
      'content-type': attachment.sniffed_type,
      'content-disposition': `${disposition}; filename="${filename(attachment.r2_key)}"`,
      'content-length': String(body.size),
      'content-security-policy': "sandbox; default-src 'none'",
      'x-content-type-options': 'nosniff',
      'cache-control': 'private, no-store',
    },
  });
};
