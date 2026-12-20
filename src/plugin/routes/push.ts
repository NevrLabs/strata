import type { APIRoute } from 'astro';

import { sha256Hex } from '../../auth/cookies';
import {
  byteLength,
  defaultTitle,
  globToRegExp,
  normalizePrefix,
  pagePathFromRel,
  parseFrontmatter,
  resolveLevel,
  selectFiles,
} from '../../sync/reconcile';
import { canonicalPath } from '../../store/paths';
import {
  MAX_BODY_BYTES,
  MAX_SYNC_BATCH,
  archiveRepoPages,
  auditSyncRows,
  completeSource,
  foreignPagePaths,
  listRepoPages,
  pushSourceByToken,
  systemReader,
  upsertRepoPage,
  type PushOwner,
  type SyncAuditRow,
} from '../../store/sync';
import { jsonResponse } from '../http';

/** §6: a push request may carry at most 8 MB of JSON, checked before a parse. */
const MAX_PUSH_BYTES = 8 * 1024 * 1024;

/** The source one Bearer token names. The route never looks at a cookie. */
const authorisedSource = async (request: Request) => {
  const header = request.headers.get('authorization') ?? '';
  if (!/^bearer\s/i.test(header)) return null;
  return pushSourceByToken(header.slice(7).trim());
};

/**
 * Push sync (P7): a docs repo's Action sends its files under a per-source
 * bearer token. No Origin check is needed on a route that ignores cookies —
 * there is no session lookup here at all, so a CSRF'd browser request carries
 * nothing the route would honour; authorisation is the token alone (K8). An
 * unknown token answers the same /404 as a missing route (K2).
 */
export const POST: APIRoute = async ({ request, rewrite }) => {
  const source = await authorisedSource(request);
  if (!source) return rewrite('/404');

  // Refuse on the declared size first, so a token holder cannot make the Worker
  // buffer 8 MB before the refusal (R-P7 m1). The check after the read stays:
  // the header can be absent or wrong.
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_PUSH_BYTES) return jsonResponse({ error: 'push over 8 MB' }, 413);

  const raw = await request.text();
  if (byteLength(raw) > MAX_PUSH_BYTES) return jsonResponse({ error: 'push over 8 MB' }, 413);

  let data: { head?: unknown; done?: unknown; allowEmpty?: unknown; files?: unknown; paths?: unknown };
  try {
    data = JSON.parse(raw) as typeof data;
  } catch {
    return jsonResponse({ error: 'expected a JSON body' }, 400);
  }
  // `null`, a number, a list: not the object the route reads.
  if (typeof data !== 'object' || data === null) return jsonResponse({ error: 'expected a JSON object' }, 400);

  if (data.done === true) return finish(source, data);
  return applyFiles(source, data);
};

/** One file as the client sent it: the repo path and its content. */
interface PushEntry {
  path: string;
  sha: string;
  body: string;
}

/** A path as a push sends it: a Markdown file named relative to the root. */
const isPushedPath = (path: unknown): path is string =>
  typeof path === 'string' && path.length > 3 && path.endsWith('.md');

/** What a push to this source may carry: a Markdown file under its glob and, when it has one, its prefix. */
const acceptsPath = (source: PushOwner, path: string): boolean => {
  const prefix = normalizePrefix(source.path_prefix);
  return path.endsWith('.md') && globToRegExp(source.glob).test(path) && (prefix === '' || path.startsWith(prefix));
};

async function applyFiles(source: PushOwner, data: { files?: unknown }): Promise<Response> {
  const files = data.files;
  if (!Array.isArray(files)) return jsonResponse({ error: 'files must be an array' }, 400);
  if (files.length > MAX_SYNC_BATCH) return jsonResponse({ error: `at most ${MAX_SYNC_BATCH} files per push` }, 413);

  const errors: { path: string; reason: string }[] = [];
  // Content decides: the hash comes from the body, never from a git host, so
  // replays and out-of-order pushes are idempotent.
  const entries: PushEntry[] = [];
  for (const file of files) {
    const path = (file as { path?: unknown } | null)?.path;
    const body = (file as { body?: unknown } | null)?.body;
    if (typeof path !== 'string' || path === '' || typeof body !== 'string') {
      errors.push({ path: String(path ?? ''), reason: 'not a { path, body } file' });
      continue;
    }
    entries.push({ path, sha: await sha256Hex(body), body });
  }

  // The same selection the pull applies to a tree: suffix and glob, then
  // canonical paths and index.md over x.md. A file that breaks a rule is a
  // per-file error, not a failure of the request.
  //
  // The prefix only decides what this source accepts. It is not removed: the
  // path the caller sends is the page's path, so `warden/x.md` is the page
  // `/warden/x` (P9). The pull removes it instead, because a repository's
  // `docs/` folder is not a place on the wiki.
  const owned: PushEntry[] = [];
  for (const entry of entries) {
    if (!acceptsPath(source, entry.path)) {
      errors.push({ path: entry.path, reason: 'outside this source' });
      continue;
    }
    owned.push(entry);
  }
  const selected = selectFiles(owned, { glob: source.glob, path_prefix: '' });
  errors.push(...selected.errors.map(({ originPath, reason }) => ({ path: originPath, reason })));
  const bodies = new Map(owned.map((entry) => [entry.path, entry.body]));

  const pages = await listRepoPages(source.id);
  const byPath = new Map(pages.map((page) => [page.path, page]));
  const foreign = await foreignPagePaths(selected.files.map((file) => file.pagePath), source.id);

  let applied = 0;
  let unchanged = 0;
  const conflicts: string[] = [];
  const audits: SyncAuditRow[] = [];

  for (const file of selected.files) {
    const existing = byPath.get(file.pagePath);
    // Unchanged file (same hash, same origin path, not archived) writes nothing.
    if (
      existing &&
      existing.status !== 'archived' &&
      existing.origin_blob_sha === file.blobSha &&
      existing.origin_path === file.originPath
    ) {
      unchanged += 1;
      continue;
    }
    if (foreign.has(file.pagePath)) {
      conflicts.push(file.pagePath);
      audits.push({ action: 'sync_conflict', path: file.pagePath, originPath: file.originPath });
      continue;
    }

    const body = bodies.get(file.originPath)!;
    const parsed = parseFrontmatter(body);
    const level = resolveLevel(parsed.level);
    if (level === null) {
      errors.push({ path: file.originPath, reason: 'invalid level' });
      audits.push({ action: 'sync_error', originPath: file.originPath, reason: 'invalid level' });
    } else if (byteLength(parsed.body) > MAX_BODY_BYTES) {
      errors.push({ path: file.originPath, reason: 'body over 1 MB' });
      audits.push({ action: 'sync_error', originPath: file.originPath, reason: 'body over 1 MB' });
    } else {
      const outcome = await upsertRepoPage(systemReader, {
        source,
        projectId: source.project_id,
        path: file.pagePath,
        originPath: file.originPath,
        blobSha: file.blobSha,
        title: parsed.title ?? defaultTitle(file.relPath),
        level,
        order: parsed.order !== null && Number.isInteger(parsed.order) ? parsed.order : 0,
        body: parsed.body,
      });
      // K14 lives inside the write: a lost race is audited, never an overwrite.
      if (outcome === 'conflict') {
        conflicts.push(file.pagePath);
        audits.push({ action: 'sync_conflict', path: file.pagePath, originPath: file.originPath });
      } else {
        applied += 1;
      }
    }
  }

  await auditSyncRows(systemReader, source, audits);
  return jsonResponse({ applied, unchanged, conflicts, errors });
}

async function finish(
  source: PushOwner,
  data: { head?: unknown; paths?: unknown; allowEmpty?: unknown },
): Promise<Response> {
  const paths = data.paths;
  // The listing is in the vocabulary of the push itself: the file paths this
  // run sent, exactly as sent. The client derives no wiki path, so it cannot
  // disagree with the server about where a page lives. The first real run of
  // the workflow did: it listed page paths, matched no page, and archived every
  // page it had just applied (P9). A listing in another vocabulary would
  // archive everything, so it is refused, not trusted (K14).
  if (!Array.isArray(paths) || paths.some((path) => !isPushedPath(path))) {
    return jsonResponse({ error: 'paths must be a list of the file paths this run pushed' }, 400);
  }
  // An empty tree archives every page of the source, so the client's word is
  // not enough: the operator must have allowed it on the source (R-P7 M4).
  if (paths.length === 0 && !(source.allow_empty === 1 && data.allowEmpty === true)) {
    return jsonResponse(
      { error: 'an empty paths list would archive everything; it needs allowEmpty: true and a source whose operator allows it' },
      400,
    );
  }

  const pages = await listRepoPages(source.id);
  // A page stays when its path is the one the rule derives from a listed file.
  // Deriving it here, with the push's own rule, is what lets the client send
  // file paths: two spellings of one file (`docs/x.md`, `./docs/x.md`) name one
  // page, where a comparison of raw strings would have found neither and
  // archived it. It also archives a page left where an earlier rule put it
  // (R-P9 M1, M2).
  const kept = new Set((paths as string[]).map((path) => canonicalPath(pagePathFromRel(path))));
  const live = pages.filter((page) => page.status !== 'archived');
  const livePaths = new Set(live.map((page) => page.path));
  const leaving = live.filter((page) => {
    // A page written under an earlier rule sits at another path than its file
    // derives now (`ns/z.md` was the page /z).
    const derived = canonicalPath(pagePathFromRel(page.origin_path));
    if (derived === page.path) return !kept.has(page.path);
    // It goes once that other page exists: a run whose push of the file was
    // refused must not take the old copy with it (R2-P9 F2). It also goes once
    // the listing no longer names its file where the rule puts it now, whether
    // the file was deleted or the caller forgot the prefix: no later run would
    // bring the page that replaces it, and a listing that keeps it by its old
    // spelling names none of the source and must not slip past the guard below
    // (R3-P9 N1, N2).
    if (kept.has(derived)) return livePaths.has(derived);
    return true;
  });
  // Emptying the source is the operator's call, however the listing gets there
  // (R-P9 M2). A caller that forgot the source's prefix had every file refused,
  // so its listing names no page of the source: for the pages that is the same
  // event as an empty folder, and it needs the same allowance.
  if (live.length > 0 && leaving.length === live.length && !(source.allow_empty === 1 && data.allowEmpty === true)) {
    return jsonResponse(
      { error: 'this paths list would archive every page of the source, because it names none of them; nothing was archived' },
      400,
    );
  }
  const batch = leaving.slice(0, MAX_SYNC_BATCH);
  await archiveRepoPages(systemReader, batch, source);
  const remaining = leaving.length - batch.length;
  // The client repeats until `remaining` is 0; then the wiki is at this commit.
  if (remaining === 0 && typeof data.head === 'string' && data.head !== '') await completeSource(source.id, data.head);
  return jsonResponse({ archived: batch.length, remaining });
}
