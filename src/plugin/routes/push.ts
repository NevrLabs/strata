import type { APIRoute } from 'astro';

import { sha256Hex } from '../../auth/cookies';
import {
  byteLength,
  defaultTitle,
  globToRegExp,
  normalizePrefix,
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
  foreignPagePaths,
  listRepoPages,
  pushSourceByToken,
  systemReader,
  upsertRepoPage,
  type SyncAuditRow,
  type SyncOwner,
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

  const raw = await request.text();
  if (byteLength(raw) > MAX_PUSH_BYTES) return jsonResponse({ error: 'push over 8 MB' }, 413);

  let data: { head?: unknown; done?: unknown; allowEmpty?: unknown; files?: unknown; paths?: unknown };
  try {
    data = JSON.parse(raw) as typeof data;
  } catch {
    return jsonResponse({ error: 'expected a JSON body' }, 400);
  }

  if (data.done === true) return finish(source, data);
  return applyFiles(source, data);
};

/** One file as the client sent it: the repo path and its content. */
interface PushEntry {
  path: string;
  sha: string;
  body: string;
}

async function applyFiles(
  source: SyncOwner & { glob: string; path_prefix: string },
  data: { files?: unknown },
): Promise<Response> {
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

  // The same selection the pull applies to a tree: suffix, glob, prefix, then
  // canonical paths and index.md over x.md. A file that breaks a rule is a
  // per-file error, not a failure of the request.
  const prefix = normalizePrefix(source.path_prefix);
  const glob = globToRegExp(source.glob);
  const owned: PushEntry[] = [];
  for (const entry of entries) {
    if (!entry.path.endsWith('.md') || !glob.test(entry.path) || (prefix !== '' && !entry.path.startsWith(prefix))) {
      errors.push({ path: entry.path, reason: 'outside this source' });
      continue;
    }
    owned.push(entry);
  }
  const selected = selectFiles(owned, source);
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
  source: SyncOwner & { glob: string; path_prefix: string },
  data: { paths?: unknown; allowEmpty?: unknown },
): Promise<Response> {
  const paths = data.paths;
  // A listing that is not a complete list of strings is a partial one, and a
  // partial listing must never archive (K14): the shape is checked, not trusted.
  if (!Array.isArray(paths) || paths.some((path) => typeof path !== 'string')) {
    return jsonResponse({ error: 'paths must be a list of page paths' }, 400);
  }
  if (paths.length === 0 && data.allowEmpty !== true) {
    return jsonResponse({ error: 'an empty paths list would archive everything; send allowEmpty: true' }, 400);
  }

  const listed = new Set(paths as string[]);
  const pages = await listRepoPages(source.id);
  const leaving = pages.filter((page) => page.status !== 'archived' && !listed.has(page.path));
  const batch = leaving.slice(0, MAX_SYNC_BATCH);
  await archiveRepoPages(systemReader, batch, source);
  // The client repeats until `remaining` is 0.
  return jsonResponse({ archived: batch.length, remaining: leaving.length - batch.length });
}
