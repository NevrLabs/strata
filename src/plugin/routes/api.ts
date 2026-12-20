import type { APIRoute } from 'astro';

import { auditTopRead, jsonNotFound, jsonResponse, parseId } from '../http';
import { getPage } from '../../store/pages';
import { canonicalPath } from '../../store/paths';
import { getDiff, getRevision } from '../../store/revisions';
import { searchPages } from '../../store/search';
import { anonymousReader, type Reader } from '../../store/types';

/**
 * Read-only JSON for the same objects as the HTML surface: a page, a revision,
 * a diff, and search. Every miss — hidden or absent — is the one `jsonNotFound`,
 * so the bodies are byte-identical (K2).
 */
export const GET: APIRoute = async ({ params, locals, request, url }) => {
  const method = request.method;
  const rest = (params.rest ?? '').split('/').filter(Boolean);
  const [kind, ...id] = rest;

  // K7: the bearer API ignores cookies. The middleware builds an agent reader
  // only from a verified bearer on this route; anything else here (a cookie
  // reader, or a bearer the router decoded past the scope check, R2-P3 N1) is
  // anonymous. Decide on the reader, not on the header.
  const reader: Reader = locals.reader.kind === 'agent' ? locals.reader : anonymousReader;
  const scope: App.Locals = { ...locals, reader };

  // N5: agents search with the same query and visibility rule as the cookie route.
  if (kind === 'search') {
    const query = (url.searchParams.get('q') ?? '').trim().slice(0, 200);
    const hits = query ? await searchPages(reader, query) : [];
    // A teaser hit carries title and level only: no body read, no read row (R1 fix 3).
    for (const hit of hits) if (!hit.teaser) await auditTopRead(scope, method, hit, 'search');
    return jsonResponse(hits, 200, method);
  }

  if (kind === 'pages') {
    const page = await getPage(reader, canonicalPath('/' + id.join('/')));
    if (page) {
      await auditTopRead(scope, method, page);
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
    const revision = revisionId === null ? null : await getRevision(reader, revisionId);
    if (revision) {
      await auditTopRead(scope, method, { id: revision.page_id, revision_id: revision.id, level: revision.level });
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
    const diff = before === null || after === null ? null : await getDiff(reader, before, after);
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
