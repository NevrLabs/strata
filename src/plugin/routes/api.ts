import type { APIRoute } from 'astro';

import { auditTopRead, jsonNotFound, jsonResponse, parseId } from '../http';
import { getPage } from '../../store/pages';
import { canonicalPath } from '../../store/paths';
import { getDiff, getRevision } from '../../store/revisions';

/**
 * Read-only JSON for the same five objects as the HTML surface: a page, a
 * revision, a diff. Every miss — hidden or absent — is the one `jsonNotFound`,
 * so the bodies are byte-identical (K2).
 */
export const GET: APIRoute = async ({ params, locals, request }) => {
  const method = request.method;
  const rest = (params.rest ?? '').split('/').filter(Boolean);
  const [kind, ...id] = rest;

  if (kind === 'pages') {
    const page = await getPage(locals.reader, canonicalPath('/' + id.join('/')));
    if (page) {
      await auditTopRead(locals, method, page);
      return jsonResponse(
        {
          path: page.path,
          title: page.title,
          status: page.status,
          level: page.level,
          revision_id: page.revision_id,
          body_md: page.body_md,
        },
        200,
        method,
      );
    }
  }

  if (kind === 'revisions' && id.length === 1) {
    const revisionId = parseId(id[0]);
    const revision = revisionId === null ? null : await getRevision(locals.reader, revisionId);
    if (revision) {
      await auditTopRead(locals, method, { id: revision.page_id, revision_id: revision.id, level: revision.level });
      return jsonResponse(
        {
          id: revision.id,
          page_id: revision.page_id,
          title: revision.title,
          level: revision.level,
          body_md: revision.body_md,
          author_name: revision.author_name,
          created_at: revision.created_at,
        },
        200,
        method,
      );
    }
  }

  if (kind === 'diffs' && id.length === 2) {
    const [before, after] = [parseId(id[0]), parseId(id[1])];
    const diff = before === null || after === null ? null : await getDiff(locals.reader, before, after);
    if (diff) {
      return jsonResponse(
        {
          page_id: diff.before.page_id,
          before: { id: diff.before.id, level: diff.before.level, title: diff.before.title },
          after: { id: diff.after.id, level: diff.after.level, title: diff.after.title },
        },
        200,
        method,
      );
    }
  }

  return jsonNotFound(method);
};
