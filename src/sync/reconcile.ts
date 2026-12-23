import {
  byteLength,
  canonicalPath,
  defaultTitle,
  globToRegExp,
  hasPercentEscape,
  isIndex,
  normalizePrefix,
  pagePathFromRel,
  parseFrontmatter,
  resolveLevel,
} from './content';
import {
  archiveRepoPages,
  auditSyncRows,
  completeSource,
  foreignPagePaths,
  listRepoPages,
  listSyncSources,
  markSourceRun,
  MAX_BODY_BYTES,
  MAX_SYNC_BATCH,
  saveCursor,
  systemReader,
  upsertRepoPage,
  type RepoPage,
  type SyncAuditRow,
  type SyncSource,
} from '../store/sync';
import {
  BudgetExhausted,
  fetchBudget,
  getBlob,
  getBranchHead,
  getTree,
  installationToken,
  type FetchBudget,
  type GitHubConfig,
  type TreeEntry,
} from './github';

/** The GitHub App secrets the cron reads. Optional so sync is off without them. */
export interface SyncEnv {
  GITHUB_APP_ID?: string;
  GITHUB_APP_PRIVATE_KEY?: string;
  GITHUB_INSTALLATION_ID?: string;
}

/** Null means "sync not configured": the cron logs and returns. */
export function syncConfig(env: SyncEnv): GitHubConfig | null {
  if (!env.GITHUB_APP_ID || !env.GITHUB_APP_PRIVATE_KEY || !env.GITHUB_INSTALLATION_ID) return null;
  return { appId: env.GITHUB_APP_ID, privateKey: env.GITHUB_APP_PRIVATE_KEY, installationId: env.GITHUB_INSTALLATION_ID };
}

interface PresentFile {
  originPath: string;
  blobSha: string;
  size: number | undefined;
  pagePath: string;
  relPath: string;
}

/** A file the run must not store, with the reason it is audited under. */
interface SyncError {
  originPath: string;
  reason: string;
}

/** C1: the pure helpers moved to `src/sync/content.ts`; re-exported so existing callers keep one import. */
export {
  byteLength,
  defaultTitle,
  globToRegExp,
  hasPercentEscape,
  isIndex,
  normalizePrefix,
  pagePathFromRel,
  parseFrontmatter,
  resolveLevel,
  type ParsedDoc,
} from './content';

/**
 * The files this source owns, canonicalised, and the entries it must refuse:
 * a path that does not survive `canonicalPath` matches no route (F8), and
 * `x.md` next to `x/index.md` is one page where `index.md` wins (F9). The push
 * route (P7) runs the same selection over files a client sent.
 */
export function selectFiles(
  tree: readonly TreeEntry[],
  source: Pick<SyncSource, 'glob' | 'path_prefix'>,
): { files: PresentFile[]; errors: SyncError[] } {
  const prefix = normalizePrefix(source.path_prefix);
  const glob = globToRegExp(source.glob);
  const errors: SyncError[] = [];
  const byPage = new Map<string, PresentFile>();

  for (const entry of tree) {
    if (!entry.path.endsWith('.md')) continue;
    if (!glob.test(entry.path)) continue;
    if (prefix !== '' && !entry.path.startsWith(prefix)) continue;
    // Both paths that write pages pass here, push and pull: a percent-escaped
    // name would be stored as typed and looked up decoded (R2-P7 N2).
    if (hasPercentEscape(entry.path)) {
      errors.push({ originPath: entry.path, reason: 'non-canonical path' });
      continue;
    }
    const rel = prefix === '' ? entry.path : entry.path.slice(prefix.length);
    if (rel === '') continue;

    const raw = pagePathFromRel(rel);
    const pagePath = canonicalPath(raw);
    if (pagePath === '' || pagePath !== raw) {
      errors.push({ originPath: entry.path, reason: 'non-canonical path' });
      continue;
    }

    const file: PresentFile = { originPath: entry.path, blobSha: entry.sha, size: entry.size, pagePath, relPath: rel };
    const current = byPage.get(pagePath);
    if (current === undefined) {
      byPage.set(pagePath, file);
    } else if (isIndex(rel)) {
      errors.push({ originPath: current.originPath, reason: 'duplicate path: index.md wins' });
      byPage.set(pagePath, file);
    } else {
      errors.push({ originPath: file.originPath, reason: 'duplicate path: index.md wins' });
    }
  }

  // Deterministic order so the cursor can resume by path.
  const files = [...byPage.values()].sort((a, b) =>
    a.originPath < b.originPath ? -1 : a.originPath > b.originPath ? 1 : 0,
  );
  return { files, errors };
}

/** §6: `cursor` is `<headSha>:<originPath>`, and only means something under that head. */
function parseCursor(cursor: string | null): { headSha: string; path: string } | null {
  if (cursor === null) return null;
  const split = cursor.indexOf(':');
  if (split <= 0) return null;
  return { headSha: cursor.slice(0, split), path: cursor.slice(split + 1) };
}

async function reconcileOne(
  source: SyncSource,
  token: string,
  fetchImpl: typeof fetch,
  fetches: FetchBudget,
): Promise<void> {
  const headSha = await getBranchHead(source.repo, source.branch, token, fetchImpl, fetches);
  // Nothing new and nothing to resume: do not re-read a tree nobody changed.
  if (headSha === source.last_applied_sha && source.cursor === null) return;

  const prefix = normalizePrefix(source.path_prefix);
  let tree: TreeEntry[];
  try {
    tree = await getTree(source.repo, headSha, token, fetchImpl, prefix, fetches);
  } catch (error) {
    // A walk that runs out of budget saves nothing and would otherwise only reach
    // the log: leave a row an operator can see (R2-P4 N3).
    if (error instanceof BudgetExhausted) {
      await auditSyncRows(systemReader, source, [
        { action: 'sync_error', originPath: source.path_prefix || '/', reason: 'budget exhausted during tree walk' },
      ]);
    }
    throw error;
  }
  const { files, errors } = selectFiles(tree, source);

  // A cursor taken under another head cannot be trusted: start over.
  const cursor = parseCursor(source.cursor);
  const resuming = cursor !== null && cursor.headSha === headSha;
  const resumeAfter = resuming ? cursor.path : null;

  // This run's refusals and its archives are collected and written in batches at
  // the end, and every one counts against the per-run cap as a unit of work, so
  // D1 work is bounded like the fetches are (R2-P4 N4). Nothing is written before
  // the end of a run that throws, so a retry cannot duplicate a row.
  const audits: SyncAuditRow[] = [];
  let units = 0;
  // Tree-level errors are audited once per head, not on every resumed tick.
  if (!resuming) {
    for (const error of errors) audits.push({ action: 'sync_error', originPath: error.originPath, reason: error.reason });
    units += errors.length;
  }

  const pages = await listRepoPages(source.id);
  const byPath = new Map<string, RepoPage>(pages.map((page) => [page.path, page]));
  // Presence is by page path: a rename onto the same page (`x.md` -> `x/index.md`)
  // keeps the page and only moves its origin (R2-P4 N1).
  const presentPaths = new Set(files.map((file) => file.pagePath));
  const foreign = await foreignPagePaths([...presentPaths], source.id);

  let capped = false;
  let lastPath: string | null = null;

  for (const file of files) {
    // Resume from the previous capped run: everything at or before the cursor is done.
    if (resumeAfter !== null && file.originPath <= resumeAfter) continue;

    const existing = byPath.get(file.pagePath);
    // Unchanged -> no new revision, unless the page was archived: a file that
    // comes back with the same blob SHA (revert, force-push) is republished (F4).
    // A rename with the same content still goes through the upsert, so the page's
    // `origin_path` follows the file (R2-P4 N1).
    if (
      existing &&
      existing.status !== 'archived' &&
      existing.origin_blob_sha === file.blobSha &&
      existing.origin_path === file.originPath
    )
      continue;

    if (units >= MAX_SYNC_BATCH) {
      capped = true;
      break;
    }

    // A page this source does not own is refused before its blob is fetched
    // (R2-P4 N5); the write batch repeats the rule for a page that appears later.
    if (foreign.has(file.pagePath)) {
      audits.push({ action: 'sync_conflict', path: file.pagePath, originPath: file.originPath });
      units += 1;
      lastPath = file.originPath;
      continue;
    }

    // The tree serves each blob's size, so an oversized file is refused before it
    // is downloaded (a 100 MB blob would take the whole isolate down).
    if (file.size !== undefined && file.size > MAX_BODY_BYTES) {
      audits.push({ action: 'sync_error', originPath: file.originPath, reason: 'blob over 1 MB' });
      units += 1;
      lastPath = file.originPath;
      continue;
    }

    // One fetch budget per invocation, shared across sources: the check is here,
    // before `getBlob`, so the last subrequest is never spent and thrown away.
    if (fetches.remaining <= 0) {
      capped = true;
      break;
    }

    const raw = await getBlob(source.repo, file.blobSha, token, fetchImpl, fetches);
    const parsed = parseFrontmatter(raw);
    const level = resolveLevel(parsed.level);
    if (level === null) {
      audits.push({ action: 'sync_error', originPath: file.originPath, reason: 'invalid level' });
    } else if (byteLength(parsed.body) > MAX_BODY_BYTES) {
      audits.push({ action: 'sync_error', originPath: file.originPath, reason: 'body over 1 MB' });
    } else {
      const outcome = await upsertRepoPage(systemReader, {
        source,
        // L10: the pull source is bound to its own project (root after the
        // migration); a tree path that names another project is refused and
        // audited, nothing written (R1 fix 1).
        projectId: source.project_id,
        path: file.pagePath,
        originPath: file.originPath,
        blobSha: file.blobSha,
        title: parsed.title ?? defaultTitle(file.relPath),
        level,
        order: parsed.order !== null && Number.isInteger(parsed.order) ? parsed.order : 0,
        body: parsed.body,
      });
      // The write itself carries the K14/ownership guard, so losing the race is a
      // no-op audit row, not an overwrite.
      if (outcome === 'conflict') audits.push({ action: 'sync_conflict', path: file.pagePath, originPath: file.originPath });
    }
    units += 1;
    lastPath = file.originPath;
  }

  // Files that left the tree archive their repo page, every run (the tree is
  // authoritative), as many as the cap leaves room for; the rest wait a tick.
  const leaving = pages.filter((page) => page.status !== 'archived' && !presentPaths.has(page.path));
  const archives = leaving.slice(0, Math.max(MAX_SYNC_BATCH - units, 0));
  if (archives.length < leaving.length) capped = true;

  await auditSyncRows(systemReader, source, audits);
  await archiveRepoPages(systemReader, archives, source);

  // `<head>:` with no path still marks "this head has started", so the following
  // tick neither re-audits its tree errors nor mistakes itself for a fresh head.
  if (capped) await saveCursor(source.id, `${headSha}:${lastPath ?? resumeAfter ?? ''}`, source.project_id);
  else await completeSource(source.id, headSha, source.project_id);
}

/**
 * Reconcile one source end to end: exchange the App JWT, read the tree, apply
 * it. Exported so tests drive a single source without disturbing others.
 */
export async function reconcileSource(
  source: SyncSource,
  cfg: GitHubConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const fetches = fetchBudget();
  const token = await installationToken(cfg, fetchImpl, fetches);
  await reconcileOne(source, token, fetchImpl, fetches);
}

/**
 * One cron tick: reconcile every `sync_sources` row under one fetch budget. One
 * source failing must not block the rest, so each is caught and logged.
 */
export async function reconcile(cfg: GitHubConfig, fetchImpl: typeof fetch = fetch): Promise<void> {
  const sources = await listSyncSources();
  if (sources.length === 0) return;

  const fetches = fetchBudget();
  const token = await installationToken(cfg, fetchImpl, fetches);
  // Least recently run first, and a source that ran goes to the back, so one that
  // eats the whole budget cannot starve the rest tick after tick (R2-P4 N3).
  for (const source of sources) {
    if (fetches.remaining <= 0) break;
    try {
      await reconcileOne(source, token, fetchImpl, fetches);
    } catch (error) {
      console.error(`sync ${source.repo}:`, error);
    }
    await markSourceRun(source.id, source.project_id);
  }
}
