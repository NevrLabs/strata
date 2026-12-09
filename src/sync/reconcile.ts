import { TOP_LEVEL } from '../levels';
import { canonicalPath } from '../store/paths';
import {
  archiveRepoPage,
  auditSyncConflict,
  auditSyncError,
  completeSource,
  listSourcePages,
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
  FetchBudget,
  getBlob,
  getBranchHead,
  getTree,
  installationToken,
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

/** F7: a tree entry whose blob is over 1 MB is skipped before it is fetched. */
export const MAX_SYNC_BLOB_BYTES = 1048576;

interface PresentFile {
  originPath: string;
  blobSha: string;
  size: number;
  pagePath: string;
  relPath: string;
}

interface SyncError {
  originPath: string;
  reason: string;
}

interface ParsedDoc {
  body: string;
  title: string | null;
  level: number | null;
  order: number | null;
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

/** Whether a relative path is a directory index (`index.md`). */
function isIndexFile(rel: string): boolean {
  return rel === 'index.md' || rel.endsWith('/index.md');
}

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

  // TODO(P3 merge): frontmatter `description` is stored on revisions, not pages.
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

function selectFiles(
  tree: TreeEntry[],
  source: SyncSource,
): { files: PresentFile[]; errors: SyncError[] } {
  const prefix = normalizePrefix(source.path_prefix);
  const glob = globToRegExp(source.glob);
  const files: PresentFile[] = [];
  const errors: SyncError[] = [];
  for (const entry of tree) {
    if (!entry.path.endsWith('.md')) continue;
    if (!glob.test(entry.path)) continue;
    if (prefix !== '' && !entry.path.startsWith(prefix)) continue;
    const rel = prefix === '' ? entry.path : entry.path.slice(prefix.length);
    const raw = pagePathFromRel(rel);
    // F8: repo paths must be canonical, like every other write path.
    const pagePath = canonicalPath(raw);
    if (pagePath === '' || pagePath !== raw) {
      errors.push({ originPath: entry.path, reason: 'non-canonical path' });
      continue;
    }
    files.push({ originPath: entry.path, blobSha: entry.sha, size: entry.size, pagePath, relPath: rel });
  }
  // Deterministic order so the cursor can resume by path.
  files.sort((a, b) => (a.originPath < b.originPath ? -1 : a.originPath > b.originPath ? 1 : 0));

  // F9: `x.md` and `x/index.md` map to one page; `index.md` wins, the other errors.
  const unique: PresentFile[] = [];
  const seen = new Map<string, PresentFile>();
  for (const file of files) {
    const prior = seen.get(file.pagePath);
    if (!prior) {
      seen.set(file.pagePath, file);
      unique.push(file);
      continue;
    }
    if (isIndexFile(file.relPath) && !isIndexFile(prior.relPath)) {
      seen.set(file.pagePath, file);
      unique[unique.indexOf(prior)] = file;
      errors.push({ originPath: prior.originPath, reason: 'duplicate page path: index.md wins' });
    } else {
      errors.push({ originPath: file.originPath, reason: 'duplicate page path: index.md wins' });
    }
  }
  unique.sort((a, b) => (a.originPath < b.originPath ? -1 : a.originPath > b.originPath ? 1 : 0));
  return { files: unique, errors };
}

/** The head a stored cursor belongs to (`headSha:path`). */
function cursorHead(cursor: string): string {
  return cursor.slice(0, cursor.indexOf(':'));
}

/** The resume path a stored cursor carries, or null when it is malformed. */
function cursorPath(cursor: string): string | null {
  const index = cursor.indexOf(':');
  return index === -1 ? null : cursor.slice(index + 1);
}

async function reconcileOne(
  source: SyncSource,
  token: string,
  fetchImpl: typeof fetch,
  budget: FetchBudget,
): Promise<void> {
  const headSha = await getBranchHead(source.repo, source.branch, token, fetchImpl);

  // F10: a fully-applied, unchanged head has nothing to do (and skips re-auditing
  // stable conflicts/errors every tick).
  if (source.cursor === null && source.last_applied_sha === headSha) return;

  const tree = await getTree(source.repo, headSha, token, fetchImpl, normalizePrefix(source.path_prefix), budget);
  const { files, errors } = selectFiles(tree, source);

  const sourcePages = await listSourcePages(source.id);
  const byPath = new Map<string, RepoPage>(sourcePages.map((page) => [page.path, page]));
  const presentOrigins = new Set(files.map((file) => file.originPath));
  const presentPaths = new Set(files.map((file) => file.pagePath));
  const webPaths = await webPagePaths([...presentPaths]);

  for (const error of errors) {
    await auditSyncError(systemReader, source, error.originPath, error.reason);
  }

  // F11: the cursor is scoped to this head; a different head ignores it.
  const resumeAfter =
    source.cursor !== null && cursorHead(source.cursor) === headSha ? cursorPath(source.cursor) : null;

  let upserts = 0;
  let capped = false;
  let resumePoint: string | null = null;

  for (const file of files) {
    if (resumeAfter !== null && file.originPath <= resumeAfter) continue;

    const existing = byPath.get(file.pagePath);
    // F4: an archived page whose file returns must be republished, so skip only
    // when the blob is unchanged *and* the page is live.
    if (existing && existing.origin_blob_sha === file.blobSha && existing.status !== 'archived') {
      resumePoint = file.originPath;
      continue;
    }

    if (webPaths.has(file.pagePath)) {
      await auditSyncConflict(systemReader, source, file.pagePath, file.originPath);
      resumePoint = file.originPath;
      continue;
    }

    // F7: skip an over-1-MB blob by its tree size, before fetching it.
    if (file.size > MAX_SYNC_BLOB_BYTES) {
      await auditSyncError(systemReader, source, file.originPath, 'blob over 1 MB');
      resumePoint = file.originPath;
      continue;
    }

    // F7: one fetch budget per invocation, shared across sources, checked before getBlob.
    if (!budget.spend()) {
      capped = true;
      break;
    }

    const raw = await getBlob(source.repo, file.blobSha, token, fetchImpl);
    const parsed = parseFrontmatter(raw);
    const level = resolveLevel(parsed.level);
    if (level === null) {
      await auditSyncError(systemReader, source, file.originPath, 'invalid level');
      resumePoint = file.originPath;
      continue;
    }
    if (byteLength(parsed.body) > MAX_BODY_BYTES) {
      await auditSyncError(systemReader, source, file.originPath, 'body over 1 MB');
      resumePoint = file.originPath;
      continue;
    }

    if (upserts >= MAX_SYNC_BATCH) {
      capped = true;
      break;
    }

    const applied = await upsertRepoPage(systemReader, {
      source,
      path: file.pagePath,
      originPath: file.originPath,
      blobSha: file.blobSha,
      title: parsed.title ?? defaultTitle(file.relPath),
      level,
      order: parsed.order !== null && Number.isInteger(parsed.order) ? parsed.order : 0,
      body: parsed.body,
    });
    if (!applied) {
      await auditSyncConflict(systemReader, source, file.pagePath, file.originPath);
    }
    upserts += 1;
    resumePoint = file.originPath;
  }

  // Files that left the tree archive their repo page, every run (the tree is authoritative).
  for (const page of sourcePages) {
    if (page.status !== 'archived' && !presentOrigins.has(page.origin_path)) {
      await archiveRepoPage(systemReader, page, source);
    }
  }

  if (capped) {
    if (resumePoint !== null) await saveCursor(source.id, `${headSha}:${resumePoint}`);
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
  const token = await installationToken(cfg, fetchImpl);
  await reconcileOne(source, token, fetchImpl, new FetchBudget());
}

/**
 * One cron tick: reconcile every `sync_sources` row. One source failing must
 * not block the rest, so each is caught and logged. The fetch budget is shared
 * across all sources in the invocation (F7).
 */
export async function reconcile(cfg: GitHubConfig, fetchImpl: typeof fetch = fetch): Promise<void> {
  const sources = await listSyncSources();
  if (sources.length === 0) return;

  const token = await installationToken(cfg, fetchImpl);
  const budget = new FetchBudget();
  for (const source of sources) {
    try {
      await reconcileOne(source, token, fetchImpl, budget);
    } catch (error) {
      console.error(`sync ${source.repo}:`, error);
    }
  }
}
