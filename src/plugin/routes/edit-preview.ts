import type { APIRoute } from 'astro';

import { isSameOrigin } from '../../auth/http';
import { isIndexSource, pageLinks, renderMarkdown } from '../../render/markdown';
import { canWrite, visiblePaths } from '../../store/pages';
import { canonicalPath } from '../../store/paths';
import { editorTarget, MAX_BODY } from '../../store/write';
import { jsonResponse } from '../http';

interface PreviewBody {
  path?: unknown;
  body_md?: unknown;
}

/**
 * `POST /_strata/edit/preview` (§6): the editor's live preview, rendered by the
 * same markdown-it pipeline as a served page, so what an editor sees is what a
 * reader gets. Links are filtered by the editor's own visibility set (K3); the
 * response is a fragment, never a page.
 */
export const POST: APIRoute = async ({ request, locals }) => {
  if (!isSameOrigin(request)) return jsonResponse({ error: 'cross-origin POST' }, 403);
  if (!canWrite(locals.reader)) return jsonResponse({ error: 'preview needs page:write' }, 403);

  let body: PreviewBody;
  try {
    const parsed: unknown = await request.json();
    if (typeof parsed !== 'object' || parsed === null) return jsonResponse({ error: 'expected a JSON object' }, 400);
    body = parsed as PreviewBody;
  } catch {
    return jsonResponse({ error: 'expected a JSON object' }, 400);
  }

  const path = canonicalPath('/' + (typeof body.path === 'string' ? body.path : ''));
  const bodyMd = typeof body.body_md === 'string' ? body.body_md : '';
  if (path === '') return jsonResponse({ error: 'bad path' }, 400);
  if (new TextEncoder().encode(bodyMd).length > MAX_BODY) return jsonResponse({ error: 'body over 1 MB' }, 400);

  // P10: the preview resolves links exactly as the page will once it is saved.
  // ponytail: one indexed read per preview; a writer with no editable version of the page (its head above their clearance, or archived) gets the file rule.
  const fromIndex = isIndexSource((await editorTarget(locals.reader, path))?.origin_path);
  const visible = await visiblePaths(locals.reader, pageLinks(bodyMd, path, fromIndex));
  const { html } = renderMarkdown(bodyMd, { currentPath: path, visible, fromIndex });
  return jsonResponse({ html });
};
