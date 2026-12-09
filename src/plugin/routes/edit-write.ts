import type { APIRoute } from 'astro';

import { isSameOrigin } from '../../auth/http';
import { canonicalPath } from '../../store/paths';
import { archivePage, publishRevision, saveRevision, WriteError } from '../../store/write';
import { lineDiff } from '../diff';
import { auditTopRead, jsonResponse } from '../http';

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
 * `POST /_strata/edit/write/<path>`: save, publish and archive for the editor.
 * Every POST is same-origin (K8); the store owns the permissions, the levels,
 * the compare-and-swap and the §6 level-drop re-check (`locals.refreshNow`), so
 * this route decides nothing from a read of its own. A conflict answers 409
 * with a diff against the current head, which is what the editor shows instead
 * of losing the reader's work (K9).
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

  const reader = locals.reader;
  const path = canonicalPath('/' + (params.path ?? ''));
  if (path === '') return jsonResponse({ error: 'not found' }, 404);

  try {
    if (body.action === 'save') {
      return jsonResponse(
        await saveRevision(
          reader,
          {
            path,
            title: text(body.title),
            level: id(body.level),
            order: id(body.order),
            description: text(body.description),
            body_md: text(body.body_md),
            base_revision_id: id(body.base_revision_id),
          },
          // §6: the store calls this only when the level drops, against the row
          // it authorised; absent (a harness, a test) means the drop fails closed.
          { recheck: locals.refreshNow },
        ),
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
          order: id(body.order),
        }),
      );
    }

    if (body.action === 'archive') {
      return jsonResponse(await archivePage(reader, path));
    }

    return jsonResponse({ error: 'unknown action' }, 400);
  } catch (error) {
    if (!(error instanceof WriteError)) throw error;
    if (error.status === 409 && error.head) {
      // K12/F4: the conflict body carries the head's full text.
      await auditTopRead(locals, request.method, {
        id: error.head.page_id,
        revision_id: error.head.revision_id,
        level: error.head.level,
      });
      return jsonResponse(
        { error: error.message, head: error.head, diff: lineDiff(text(body.body_md), error.head.body_md) },
        error.status,
      );
    }
    return jsonResponse({ error: error.message }, error.status);
  }
};
