import { TOP_LEVEL } from '../levels';
import { canonicalPath } from '../store/paths';
import {
  archiveRepoPage,
  auditSyncConflict,
  auditSyncError,
  completeSource,
  listRepoPages,
  listSyncSources,
  MAX_BODY_BYTES,
  MAX_SYNC_BATCH,
  saveCursor,
  systemReader,
  upsertRepoPage,
  webPagePaths,
  type RepoPage,
  type SyncSource,
} from '../store/sync';
import {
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

interface ParsedDoc {
  body: string;
  title: string | null;
  level: number | null;
  order: number | null;
}

/** A file the run must not store, with the reason it is audited under. */
interface SyncError {
  originPath: string;
  reason: string;
}

/** `docs/` stays `docs/`; `''` and `'/'` mean the repo root. */
function normalizePrefix(prefix: string): string {
  if (prefix === '' || prefix === '/') return '';
  return prefix.endsWith('/') ? prefix : `${prefix}/`;
}

/** `guide/intro.md` → `/guide/intro`; `index.md` maps to its directory (design §6). */
function pagePathFromRel(rel: string): string {
  const withoutExt = rel.endsWith('.md') ? rel.slice(0, -3) : rel;
  const segments = withoutExt.split('/').filter((segment) => segment !== '');
  if (segments[segments.length - 1] === 'index') segments.pop();
  return `/${segments.join('/')}`;
}

const isIndex = (rel: string): boolean => rel === 'index.md' || rel.endsWith('/index.md');

/** A missing frontmatter title falls back to the file's own name. */
function defaultTitle(rel: string): string {
  const withoutExt = rel.endsWith('.md') ? rel.slice(0, -3) : rel;
  const segments = withoutExt.split('/').filter(Boolean);
  if (segments[segments.length - 1] === 'index') segments.pop();
  return segments[segments.length - 1] ?? '';
}

// Glob → regex: `**` → `.*`, `*` → `[^/]*`, `?` → `[^/]`; enough for `**/*.md` and friends.
function globToRegExp(glob: string): RegExp {
  let pattern = '^';
  for (let index = 0; index < glob.length; index += 1) {
    const char = glob[index];
    if (char === '*') {
      if (glob[index + 1] === '*') {
        if (glob[index + 2] === '/') {
          // `**/` also matches zero directories, so a top-level file is found.
          pattern += '(?:.*/)?';
          index += 2;
        } else {
          pattern += '.*';
          index += 1;
        }
      } else {
        pattern += '[^/]*';
      }
    } else if (char === '?') {
      pattern += '[^/]';
    } else if ('\\^$.+()[]{}|'.includes(char)) {
      pattern += `\\${char}`;
    } else {
      pattern += char;
    }
  }
  return new RegExp(`${pattern}$`);
}

/** TODO(P3 merge): `description` storage lands on `revisions` with P3; ignored here. */

/**
 * Minimal YAML frontmatter: a `---` fence around `key: value` lines. Fields the
 * sync stores: `title`, `level`, `order`. Anything unrecognised is ignored, and
 * the fence is stripped from the stored body.
 */
function parseFrontmatter(raw: string): ParsedDoc {
  const empty: ParsedDoc = { body: raw, title: null, level: null, order: null };
  if (!raw.startsWith('---')) return empty;

  const lines = raw.split(/\r?\n/);
  if (lines[0].trim() !== '---') return empty;

  const close = lines.slice(1).findIndex((line) => line.trim() === '---' || line.trim() === '...');
  if (close === -1) return empty;

  const data: Record<string, string> = {};
  for (const line of lines.slice(1, close + 1)) {
    const match = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (match) data[match[1]] = match[2].trim();
  }

  const number = (key: string): number | null => {
    const value = data[key];
    if (value === undefined || value === '') return null;
    return Number(value);
  };

  return {
    body: lines.slice(close + 2).join('\n'),
    title: data.title === undefined || data.title === '' ? null : data.title,
    level: number('level'),
    order: number('order'),
  };
}

/** Missing level → top level; a present but invalid level is an error (fail closed). */
function resolveLevel(value: number | null): number | null {
  if (value === null) return TOP_LEVEL;
  if (!Number.isInteger(value) || value < 1 || value > TOP_LEVEL) return null;
  return value;
}

function byteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}

/**
 * The files this source owns, canonicalised, and the entries it must refuse:
 * a path that does not survive `canonicalPath` matches no route (F8), and
 * `x.md` next to `x/index.md` is one page where `index.md` wins (F9).
 */
function selectFiles(tree: readonly TreeEntry[], source: SyncSource): { files: PresentFile[]; errors: SyncError[] } {
  const prefix = normalizePrefix(source.path_prefix);
  const glob = globToRegExp(source.glob);
  const errors: SyncError[] = [];
  const byPage = new Map<string, PresentFile>();

  for (const entry of tree) {
    if (!entry.path.endsWith('.md')) continue;
    if (!glob.test(entry.path)) continue;
    if (prefix !== '' && !entry.path.startsWith(prefix)) continue;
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
  const tree = await getTree(source.repo, headSha, token, fetchImpl, prefix, fetches);
  const { files, errors } = selectFiles(tree, source);
  for (const error of errors) await auditSyncError(systemReader, source, error.originPath, error.reason);

  const pages = await listRepoPages(source.id);
  const byPath = new Map<string, RepoPage>(pages.map((page) => [page.path, page]));
  // Presence is by page path: a rename onto the same page (`x.md` → `x/index.md`)
  // keeps the page and only moves its origin (R2-P4 N1).
  const presentPaths = new Set(files.map((file) => file.pagePath));
  const webPaths = await webPagePaths(files.map((file) => file.pagePath));

  // A cursor taken under another head cannot be trusted: start over.
  const cursor = parseCursor(source.cursor);
  const resumeAfter = cursor !== null && cursor.headSha === headSha ? cursor.path : null;

  let upserts = 0;
  let capped = false;
  let lastPath: string | null = null;

  for (const file of files) {
    // Resume from the previous capped run: everything at or before the cursor is done.
    if (resumeAfter !== null && file.originPath <= resumeAfter) continue;

    const existing = byPath.get(file.pagePath);
    // Unchanged → no new revision, unless the page was archived: a file that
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

    if (webPaths.has(file.pagePath)) {
      await auditSyncConflict(systemReader, source, file.pagePath, file.originPath);
      lastPath = file.originPath;
      continue;
    }

    // The tree serves each blob's size, so an oversized file is refused before it
    // is downloaded (a 100 MB blob would take the whole isolate down).
    if (file.size !== undefined && file.size > MAX_BODY_BYTES) {
      await auditSyncError(systemReader, source, file.originPath, 'blob over 1 MB');
      lastPath = file.originPath;
      continue;
    }

    // One fetch budget per invocation, shared across sources: the check is here,
    // before `getBlob`, so the last subrequest is never spent and thrown away.
    if (upserts >= MAX_SYNC_BATCH || fetches.remaining <= 0) {
      capped = true;
      break;
    }

    const raw = await getBlob(source.repo, file.blobSha, token, fetchImpl, fetches);
    const parsed = parseFrontmatter(raw);
    const level = resolveLevel(parsed.level);
    if (level === null) {
      await auditSyncError(systemReader, source, file.originPath, 'invalid level');
      lastPath = file.originPath;
      continue;
    }
    if (byteLength(parsed.body) > MAX_BODY_BYTES) {
      await auditSyncError(systemReader, source, file.originPath, 'body over 1 MB');
      lastPath = file.originPath;
      continue;
    }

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
    // The write itself carries the K14/ownership guard, so losing the race is a
    // no-op audit row, not an overwrite.
    if (outcome === 'conflict') await auditSyncConflict(systemReader, source, file.pagePath, file.originPath);
    else upserts += 1;
    lastPath = file.originPath;
  }

  // Files that left the tree archive their repo page, every run (the tree is authoritative).
  for (const page of pages) {
    if (page.status !== 'archived' && !presentPaths.has(page.path)) {
      await archiveRepoPage(systemReader, page, source);
    }
  }

  if (capped) {
    if (lastPath !== null) await saveCursor(source.id, `${headSha}:${lastPath}`);
  } else {
    await completeSource(source.id, headSha);
  }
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
  for (const source of sources) {
    try {
      await reconcileOne(source, token, fetchImpl, fetches);
    } catch (error) {
      console.error(`sync ${source.repo}:`, error);
    }
  }
}
