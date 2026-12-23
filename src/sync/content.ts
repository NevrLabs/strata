/**
 * C1 — the pure content helpers shared by the pull and the compiler ingest
 * (design v0.8 §8.2). Moved out of `src/sync/reconcile.ts` so the compiler path
 * imports no store: no D1, no `env`, nothing but the ladder constant.
 */
import { TOP_LEVEL } from '../levels';

export interface ParsedDoc {
  body: string;
  title: string | null;
  level: number | null;
  order: number | null;
}

/**
 * K2: paths are canonicalised by rewriting alone, before any lookup, so
 * `/docs//a/`, `/docs/./a` and `/docs/a` all resolve to the same row and the
 * same 404. A path that cannot be canonicalised yields `''`, which matches
 * nothing.
 */
export function canonicalPath(raw: string): string {
  const segments = raw.split('/').filter((segment) => segment !== '' && segment !== '.');
  if (segments.includes('..') || segments.some((segment) => /[\u0000-\u001f\u007f\\]/.test(segment))) return '';
  return '/' + segments.join('/');
}

/** `docs/` stays `docs/`; `''` and `'/'` mean the repo root. */
export function normalizePrefix(prefix: string): string {
  if (prefix === '' || prefix === '/') return '';
  return prefix.endsWith('/') ? prefix : `${prefix}/`;
}

/** `guide/intro.md` → `/guide/intro`; `index.md` maps to its directory (design §6). */
export function pagePathFromRel(rel: string): string {
  const withoutExt = rel.endsWith('.md') ? rel.slice(0, -3) : rel;
  const segments = withoutExt.split('/').filter((segment) => segment !== '');
  if (segments[segments.length - 1] === 'index') segments.pop();
  return `/${segments.join('/')}`;
}

export const isIndex = (rel: string): boolean => rel === 'index.md' || rel.endsWith('/index.md');

/** A missing frontmatter title falls back to the file's own name. */
export function defaultTitle(rel: string): string {
  const withoutExt = rel.endsWith('.md') ? rel.slice(0, -3) : rel;
  const segments = withoutExt.split('/').filter(Boolean);
  if (segments[segments.length - 1] === 'index') segments.pop();
  return segments[segments.length - 1] ?? '';
}

// Glob → regex: `**` → `.*`, `*` → `[^/]*`, `?` → `[^/]`; enough for `**/*.md` and friends.
export function globToRegExp(glob: string): RegExp {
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
export function parseFrontmatter(raw: string): ParsedDoc {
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
export function resolveLevel(value: number | null): number | null {
  if (value === null) return TOP_LEVEL;
  if (!Number.isInteger(value) || value < 1 || value > TOP_LEVEL) return null;
  return value;
}

export function byteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}

/**
 * A path with a percent-escape (`docs/%2e%2e/x.md`, `caf%C3%A9.md`) survives
 * `canonicalPath` as typed, but every route decodes it before the lookup, so
 * the page could never be opened (R-P7 m5). Clients send file names as they are.
 * A lone `%` (`100%.md`) encodes nothing and aliases nothing: it is a name.
 */
export function hasPercentEscape(path: string): boolean {
  try {
    return decodeURIComponent(path) !== path;
  } catch {
    return false;
  }
}
