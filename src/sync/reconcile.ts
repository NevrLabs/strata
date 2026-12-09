import { TOP_LEVEL } from '../levels';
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
  upsertRepoPage,
  webPagePaths,
  type RepoPage,
  type SyncSource,
} from '../store/sync';
import { systemReader } from '../store/types';
import { getBlob, getBranchHead, getTree, installationToken, type GitHubConfig } from './github';

/** The GitHub App secrets the cron reads. Optional so sync is off without them. */
export interface SyncEnv {
  GITHUB_APP_ID?: string;
  GITHUB_APP_PRIVATE_KEY?: string;
  GITHUB_INSTALLATION_ID?: string;
  // The full Worker env carries bindings and vars beyond these three; accept it
  // as a whole so `env: Env` is assignable (an all-optional interface is a
  // "weak type", which TypeScript rejects otherwise).
  [key: string]: unknown;
}

/** Null means "sync not configured": the cron logs and returns. */
export function syncConfig(env: SyncEnv): GitHubConfig | null {
  if (!env.GITHUB_APP_ID || !env.GITHUB_APP_PRIVATE_KEY || !env.GITHUB_INSTALLATION_ID) return null;
  return { appId: env.GITHUB_APP_ID, privateKey: env.GITHUB_APP_PRIVATE_KEY, installationId: env.GITHUB_INSTALLATION_ID };
}

interface PresentFile {
  originPath: string;
  blobSha: string;
  pagePath: string;
  relPath: string;
}

interface ParsedDoc {
  body: string;
  title: string | null;
  level: number | null;
  order: number | null;
  description: string | null;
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
 * sync stores: `title`, `level`, `order`, `description`. Anything unrecognised
 * is ignored, and the fence is stripped from the stored body.
 */
function parseFrontmatter(raw: string): ParsedDoc {
  const empty: ParsedDoc = { body: raw, title: null, level: null, order: null, description: null };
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
    description: data.description === undefined || data.description === '' ? null : data.description,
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

function selectFiles(tree: Array<{ path: string; sha: string }>, source: SyncSource): PresentFile[] {
  const prefix = normalizePrefix(source.path_prefix);
  const glob = globToRegExp(source.glob);
  const files: PresentFile[] = [];
  for (const entry of tree) {
    if (!entry.path.endsWith('.md')) continue;
    if (!glob.test(entry.path)) continue;
    if (prefix !== '' && !entry.path.startsWith(prefix)) continue;
    const rel = prefix === '' ? entry.path : entry.path.slice(prefix.length);
    files.push({ originPath: entry.path, blobSha: entry.sha, pagePath: pagePathFromRel(rel), relPath: rel });
  }
  // Deterministic order so the cursor can resume by path.
  files.sort((a, b) => (a.originPath < b.originPath ? -1 : a.originPath > b.originPath ? 1 : 0));
  return files;
}

async function reconcileOne(source: SyncSource, token: string, fetchImpl: typeof fetch): Promise<void> {
  const headSha = await getBranchHead(source.repo, source.branch, token, fetchImpl);
  const tree = await getTree(source.repo, headSha, token, fetchImpl);
  const files = selectFiles(tree, source);

  const repoPages = await listRepoPages(source.repo);
  const prefix = normalizePrefix(source.path_prefix);
  const sourcePages = repoPages.filter((page) => page.origin_path.startsWith(prefix));
  const byPath = new Map<string, RepoPage>(sourcePages.map((page) => [page.path, page]));
  const presentPaths = new Set(files.map((file) => file.pagePath));
  const presentOrigins = new Set(files.map((file) => file.originPath));
  const webPaths = await webPagePaths([...presentPaths]);

  let upserts = 0;
  let capped = false;
  let resumeAfter: string | null = null;

  for (const file of files) {
    // Resume from the previous capped run: everything at or before the cursor is done.
    if (source.cursor !== null && file.originPath <= source.cursor) continue;

    const existing = byPath.get(file.pagePath);
    if (existing && existing.origin_blob_sha === file.blobSha) continue; // unchanged: no new revision

    if (webPaths.has(file.pagePath)) {
      await auditSyncConflict(systemReader, source, file.pagePath, file.originPath);
      continue;
    }

    const raw = await getBlob(source.repo, file.blobSha, token, fetchImpl);
    const parsed = parseFrontmatter(raw);
    const level = resolveLevel(parsed.level);
    if (level === null) {
      await auditSyncError(systemReader, source, file.originPath, 'invalid level');
      continue;
    }
    if (byteLength(parsed.body) > MAX_BODY_BYTES) {
      await auditSyncError(systemReader, source, file.originPath, 'body over 1 MB');
      continue;
    }

    if (upserts >= MAX_SYNC_BATCH) {
      capped = true;
      break;
    }

    await upsertRepoPage(systemReader, {
      source,
      path: file.pagePath,
      originPath: file.originPath,
      blobSha: file.blobSha,
      title: parsed.title ?? defaultTitle(file.relPath),
      level,
      order: parsed.order !== null && Number.isInteger(parsed.order) ? parsed.order : 0,
      description: parsed.description ?? '',
      body: parsed.body,
    });
    upserts += 1;
    resumeAfter = file.originPath;
  }

  // Files that left the tree archive their repo page, every run (the tree is authoritative).
  for (const page of sourcePages) {
    if (page.status !== 'archived' && !presentOrigins.has(page.origin_path)) {
      await archiveRepoPage(systemReader, page, source);
    }
  }

  if (capped) {
    await saveCursor(source.id, resumeAfter as string);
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
  await reconcileOne(source, token, fetchImpl);
}

/**
 * One cron tick: reconcile every `sync_sources` row. One source failing must
 * not block the rest, so each is caught and logged.
 */
export async function reconcile(cfg: GitHubConfig, fetchImpl: typeof fetch = fetch): Promise<void> {
  const sources = await listSyncSources();
  if (sources.length === 0) return;

  const token = await installationToken(cfg, fetchImpl);
  for (const source of sources) {
    try {
      await reconcileOne(source, token, fetchImpl);
    } catch (error) {
      console.error(`sync ${source.repo}:`, error);
    }
  }
}
