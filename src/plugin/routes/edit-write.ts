import type { APIRoute } from 'astro';

import { refreshNow } from '../../auth';
import { isSameOrigin } from '../../auth/http';
import { canWrite } from '../../store/pages';
import { canonicalPath } from '../../store/paths';
import { anonymousReader, type Reader } from '../../store/types';
import { archivePage, editorTarget, publishRevision, saveRevision, WriteError } from '../../store/write';
import { lineDiff } from '../diff';
import { jsonResponse } from '../http';

interface WriteBody {
  action?: unknown;
  title?: unknown;
  level?: unknown;
  order?: unknown;
  description?: unknown;
  body_md?: unknown;
  base_revision_id?: unknown;
  base_published_revision_id?: unknown;
  revision_id?: unknown;
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const id = (value: unknown): number | null => (Number.isInteger(value) ? (value as number) : null);

/**
 * §6: lowering a level re-checks the reader against the IdP before the write,
 * so a revoked clearance cannot drop a page's classification. A refresh that
 * cannot be verified leaves an anonymous reader, which has no `page:classify`,
 * and the write is refused (fail closed).
 */
async function recheck(request: Request, locals: App.Locals, reader: Reader): Promise<Reader> {
  if (!canWrite(reader)) throw new WriteError(403, 'saving needs page:write');
  const fresh = locals.env ? await refreshNow(request, locals.env) : anonymousReader;
  if (!fresh.perms.includes('page:classify')) throw new WriteError(403, 'a level change needs page:classify');
  return fresh;
}

/**
 * `POST /_strata/edit/write/<path>`: save, publish and archive for the editor.
 * Every POST is same-origin (K8); the store owns the permissions, the levels and
 * the compare-and-swap. A conflict answers 409 with a diff against the current
 * head, which is what the editor shows instead of losing the reader's work (K9).
 */
export const POST: APIRoute = async ({ request, params, locals }) => {
  if (!isSameOrigin(request)) return jsonResponse({ error: 'cross-origin POST' }, 403);

  let body: WriteBody;
  try {
    const parsed: unknown = await request.json();
    if (typeof parsed !== 'object' || parsed === null) return jsonResponse({ error: 'expected a JSON object' }, 400);
    body = parsed as WriteBody;
  } catch {
    return jsonResponse({ error: 'expected a JSON object' }, 400);
  }

  let reader = locals.reader;
  const path = canonicalPath('/' + (params.path ?? ''));
  if (path === '') return jsonResponse({ error: 'not found' }, 404);

  try {
    if (body.action === 'save') {
      const level = id(body.level);
      if (level === null) return jsonResponse({ error: 'level is required' }, 400);
      // §6: a level *drop* is the one write that must not trust a cached session.
      if (reader.kind === 'user') {
        const target = await editorTarget(reader, path);
        if (target?.level != null && level < target.level) reader = await recheck(request, locals, reader);
      }
      return jsonResponse(
        await saveRevision(reader, {
          path,
          title: text(body.title),
          level,
          order: id(body.order) ?? 0,
          description: text(body.description),
          body_md: text(body.body_md),
          base_revision_id: id(body.base_revision_id),
        }),
      );
    }

    if (body.action === 'publish') {
      const revisionId = id(body.revision_id);
      if (revisionId === null) return jsonResponse({ error: 'revision_id is required' }, 400);
      return jsonResponse(
        await publishRevision(reader, {
          path,
          revision_id: revisionId,
          base_published_revision_id: id(body.base_published_revision_id),
        }),
      );
    }

    if (body.action === 'archive') {
      return jsonResponse(await archivePage(reader, path));
    }

    return jsonResponse({ error: 'unknown action' }, 400);
  } catch (error) {
    if (!(error instanceof WriteError)) throw error;
    const conflict =
      error.status === 409 && error.head
        ? { head: error.head, diff: lineDiff(text(body.body_md), error.head.body_md) }
        : {};
    return jsonResponse({ error: error.message, ...conflict }, error.status);
  }
};
