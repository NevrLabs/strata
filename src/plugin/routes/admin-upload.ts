import type { APIRoute } from 'astro';

import { isSameOrigin } from '../../auth/http';
import { defaultTitle, hasPercentEscape, pagePathFromRel, parseFrontmatter, resolveLevel } from '../../sync/reconcile';
import { ImportError, MAX_IMPORT, uploadPages, type UploadEntry } from '../../store/import';
import { canonicalPath } from '../../store/paths';
import { WriteError } from '../../store/write';
import { jsonNotFound, jsonResponse } from '../http';

/** §6.4: the whole upload may carry at most 8 MB, counted from its parts' sizes. */
const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;

/**
 * `POST /_strata/admin/upload` (§6.4; K8, K12, K18's upload twin, K14, L10): a plain `.md`
 * upload — multipart, one file part per page, named by its path (`guide/intro.md` is the page
 * `/guide/intro`), frontmatter `title`/`level`/`order` as the pull reads it, and an optional
 * `project` field: the source kind is `upload`, and its project's prefix is the namespace.
 *
 * An editor session with `page:write`, same-origin (K8); without the permission this is the one
 * JSON 404, as the editor's write routes answer it. The store decides everything else
 * (`uploadPages`): the import path's validation — at most 50 files, L10's project for each path, a
 * file that names another project is a `sync_conflict` (K14) — and then, for every file, the
 * editor's own admission (`admitRevision`, the save's one rule): a page the writer cannot see is
 * the 404 (K2), a git-synced page the 409, a level change needs `page:classify`, an omitted level
 * or order keeps the page's, a new page takes the default level. All-or-nothing, each page written
 * on the head its admission saw, and one `source_upload` row in the same batch (K12).
 */
export const POST: APIRoute = async ({ request, locals }) => {
  if (!isSameOrigin(request)) return jsonResponse({ error: 'cross-origin POST' }, 403);
  const reader = locals.reader;
  if (!reader.perms.includes('page:write')) return jsonNotFound('POST');

  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_UPLOAD_BYTES) return jsonResponse({ error: 'upload over 8 MB' }, 413);

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return jsonResponse({ error: 'expected a multipart body' }, 400);
  }
  const projectField = form.get('project');
  const project = typeof projectField === 'string' && projectField !== '' ? projectField : null;
  if (projectField !== null && project === null) return jsonResponse({ error: 'project must be a non-empty string' }, 400);

  const files = [...form.values()].filter((value): value is File => value instanceof File);
  if (files.length === 0) return jsonResponse({ error: 'no files' }, 400);
  if (files.length > MAX_IMPORT) return jsonResponse({ error: `at most ${MAX_IMPORT} files per upload` }, 413);

  // Everything is validated before anything is written (K18's twin): one bad file, no page.
  const entries: UploadEntry[] = [];
  const seen = new Set<string>();
  let bytes = 0;
  for (const file of files) {
    bytes += file.size;
    if (bytes > MAX_UPLOAD_BYTES) return jsonResponse({ error: 'upload over 8 MB' }, 413);
    const name = file.name;
    const raw = pagePathFromRel(name);
    const path = canonicalPath(raw);
    if (!name.endsWith('.md') || hasPercentEscape(name) || path === '' || path !== raw) {
      return jsonResponse({ error: `not a plain .md path: ${name}` }, 400);
    }
    // `x.md` beside `x/index.md` is one page; the import is all-or-nothing, so both are refused.
    if (seen.has(path)) return jsonResponse({ error: `two files for one page: ${path}` }, 400);
    seen.add(path);

    const parsed = parseFrontmatter(await file.text());
    // A missing level, order or title is the editor's "keep the page's" (a new page's level is
    // the store's default, §6, and its title the file's name): decided per page by the admission.
    const level = parsed.level === null ? null : resolveLevel(parsed.level);
    if (parsed.level !== null && level === null) return jsonResponse({ error: `invalid level in ${name}` }, 400);
    entries.push({
      path,
      title: parsed.title ?? defaultTitle(name),
      titled: parsed.title !== null,
      level,
      order: parsed.order ?? null,
      body_md: parsed.body,
      ...(project === null ? {} : { project }),
    });
  }

  try {
    const revisions = await uploadPages(
      reader,
      entries,
      { action: 'source_upload', detail: { files: entries.length, bytes, project } },
      // §6: the store calls this only when the level drops, against the row it authorised.
      { recheck: locals.refreshNow },
    );
    return jsonResponse({ imported: entries.length, revisions }, 201);
  } catch (error) {
    if (error instanceof ImportError) return jsonResponse({ error: error.message }, 400);
    // The editor's answers, as the save route gives them (K2's 404, F11's 409, §6's 403); no head:
    // an upload has no diff to show.
    if (error instanceof WriteError) return jsonResponse({ error: error.message }, error.status);
    throw error;
  }
};
