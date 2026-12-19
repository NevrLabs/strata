/**
 * Artifact verification and receipt (design v0.8 §7.3 steps 3–4, K21).
 *
 * `verify` checks the build output against the build's own account of it:
 * Astro 7.5.1 embeds the serialized SSR manifest in its server bundle
 * (`astro/dist/core/build/plugins/plugin-manifest.js:85-103,448`), whose
 * `assets` list is every file in the client output; the server output is the
 * module graph reachable from `dist/server/entry.mjs` (Astro emits no separate
 * server manifest file, and `astro:build:done` carries only prerendered routes:
 * `astro/dist/integrations/hooks.js:402-416`). Any file outside that account
 * is refused; the checks also reject symlinks, environment files, source maps,
 * private fixtures and reserved `/_strata/*` public paths.
 */
import { createHash } from 'node:crypto';
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import type { Stats } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export type Mode = 'server' | 'static';

export interface Refusal {
  path: string;
  reason: string;
}

export interface Checksum {
  path: string;
  sha256: string;
}

export interface Receipt {
  build_id: string;
  site: string;
  commit: string;
  mode: Mode;
  target: string;
  package: { name: string; version: string };
  adapter: string;
  pins: { bun: string; astro: string };
  checksums: { files: number; sha256: string };
}

interface Entry {
  rel: string;
  abs: string;
  info: Stats;
}

const posix = (path: string): string => path.split(sep).join('/');

function walk(root: string): Entry[] {
  const entries: Entry[] = [];
  const visit = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const abs = join(dir, name);
      const info = lstatSync(abs);
      const rel = posix(relative(root, abs));
      entries.push({ rel, abs, info });
      if (info.isDirectory()) visit(abs);
    }
  };
  visit(root);
  return entries;
}

const BAD_PATH = /[\\\u0000-\u001f\u007f]/;
const ENV_FILE = /^(?:\.env|\.dev\.vars)/;

function pathProblem(rel: string): string | null {
  if (rel === '' || BAD_PATH.test(rel) || rel.split('/').some((part) => part === '..' || part === '')) {
    return 'invalid path';
  }
  return null;
}

function commonProblem(rel: string, info: Stats): string | null {
  const invalid = pathProblem(rel);
  if (invalid) return invalid;
  if (info.isSymbolicLink()) return 'is a symlink';
  if (!info.isFile() && !info.isDirectory()) return 'is not a regular file or directory';
  const base = rel.split('/').pop() ?? rel;
  if (ENV_FILE.test(base)) return 'environment file is not allowed';
  if (base.endsWith('.map')) return 'source map is not allowed';
  if (/(?:^|\/)test\/fixtures(?:\/|$)/.test(rel)) return 'private fixture path is not allowed';
  return null;
}

/**
 * Find the serialized manifest object embedded in a server chunk. The bundler
 * may rename `_deserializeManifest`, so locate the object by its own required
 * shape (a JSON object with `rootDir` and the `assets` array) instead of
 * relying on a call-site alias; 7.5.1 exposed the alias, 7.5.2's output does
 * not keep it stable.
 */
function parseObjectAt(text: string, start: number): string | null {
  let depth = 0;
  let quote: string | null = null;
  let escaped = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (quote !== null) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}

function decodeLiteral(quote: string, raw: string): string {
  if (quote === '"') {
    try {
      return JSON.parse(raw) as string;
    } catch {
      return raw.slice(1, -1);
    }
  }
  return raw.slice(1, -1).replace(/\\(['\\])/g, '$1');
}

/** Tolerant reader for a minified object literal (unquoted keys, single quotes). */
function collectRefs(value: unknown, out: string[], depth = 0): void {
  if (depth > 8 || out.length > 5000) return;
  if (typeof value === 'string') {
    out.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectRefs(item, out, depth + 1);
    return;
  }
  if (typeof value === 'object' && value !== null) {
    for (const item of Object.values(value)) collectRefs(item, out, depth + 1);
  }
}

function looseManifest(slice: string): { assets: string[]; base: string; adapterName: string; refs: string[] } | null {
  const assetsMatch = slice.match(/(?:["']?assets["']?\s*:\s*)\[/);
  if (!assetsMatch || assetsMatch.index === undefined) return null;
  const open = assetsMatch.index + assetsMatch[0].length - 1;
  let depth = 0;
  let inString: string | null = null;
  let escaped = false;
  let close = -1;
  for (let i = open; i < slice.length; i += 1) {
    const ch = slice[i] as string;
    if (inString !== null) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === inString) inString = null;
      continue;
    }
    if (ch === '"' || ch === "'") inString = ch;
    else if (ch === '[') depth += 1;
    else if (ch === ']') {
      depth -= 1;
      if (depth === 0) {
        close = i;
        break;
      }
    }
  }
  if (close < 0) return null;
  const arrayText = slice.slice(open + 1, close);
  const assets: string[] = [];
  const literal = /(["'])((?:\\.|(?!\1)[^\\])*)\1/g;
  for (const match of arrayText.matchAll(literal)) {
    const quote = match[1] as string;
    const value = decodeLiteral(quote, `${quote}${match[2] as string}${quote}`);
    assets.push(value);
  }
  const strip = arrayText.replace(literal, '').replace(/[\s,]/g, '');
  if (strip !== '') return null;
  const adapter = slice.match(/["']?adapterName["']?\s*:\s*(["'])((?:\\.|(?!\1)[^\\])*)\1/);
  const base = slice.match(/["']?base["']?\s*:\s*(["'])((?:\\.|(?!\1)[^\\])*)\1/);
  return {
    assets,
    adapterName: adapter ? decodeLiteral(adapter[1] as string, `${adapter[1] as string}${adapter[2] as string}${adapter[1] as string}`) : '',
    base: base ? decodeLiteral(base[1] as string, `${base[1] as string}${base[2] as string}${base[1] as string}`) : '/',
    refs: [...assets],
  };
}

function extractManifest(files: Entry[]): { assets: string[]; base: string; adapterName: string; refs: string[] } | null {
  for (const file of files) {
    if (!file.info.isFile()) continue;
    const text = readFileSync(file.abs, 'utf8');
    const starts = new Set<number>();
    for (const pattern of [/(?:"rootDir"|rootDir)\s*:/g, /(?:"adapterName"|adapterName)\s*:/g]) {
      for (const match of text.matchAll(pattern)) {
        const at = match.index;
        if (at !== undefined && at > 0) starts.add(text.lastIndexOf('{', at));
      }
    }
    for (const start of starts) {
      if (start < 0) continue;
      const slice = parseObjectAt(text, start);
      if (slice === null) continue;
      let parsed: unknown = null;
      try {
        parsed = JSON.parse(slice);
      } catch {
        parsed = looseManifest(slice);
      }
      if (typeof parsed !== 'object' || parsed === null) continue;
      const manifest = parsed as { assets?: unknown; base?: unknown; adapterName?: unknown };
      if (Array.isArray(manifest.assets) && manifest.assets.every((item) => typeof item === 'string')) {
        const refs: string[] = [];
        collectRefs(parsed, refs);
        return {
          assets: manifest.assets,
          base: typeof manifest.base === 'string' ? manifest.base : '/',
          adapterName: typeof manifest.adapterName === 'string' ? manifest.adapterName : '',
          refs,
        };
      }
    }
  }
  return null;
}

/** A manifest string that names a file under the server output, if it does. */
function serverRef(raw: string, base: string): string | null {
  let path = raw.split(/[?#]/)[0] ?? raw;
  if (path === '' || path.includes('://') || /[\s\\\u0000-\u001f]/.test(path)) return null;
  try {
    path = decodeURIComponent(path);
  } catch {
    return null;
  }
  if (path.startsWith(base)) path = path.slice(base.length);
  while (path.startsWith('./')) path = path.slice(2);
  path = path.replace(/^\/+/, '');
  if (path === '' || path.split('/').some((part) => part === '..' || part === '.')) return null;
  return path;
}

function assetPath(asset: string, base: string): string {
  let path = asset.split(/[?#]/)[0] ?? asset;
  try {
    path = decodeURIComponent(path);
  } catch {
    // Keep the raw spelling; the file-name comparison still decides.
  }
  if (path.startsWith(base)) path = path.slice(base.length);
  return path.replace(/^\/+/, '');
}

interface Token {
  kind: 'ident' | 'string' | 'punct';
  value: string;
}

/**
 * A small JS lexer for import discovery: strings, templates, comments and
 * regex literals are skipped, so documentation and code embedded in strings
 * never look like imports (a real server bundle contains both).
 */
function tokenize(code: string): Token[] {
  const tokens: Token[] = [];
  const identChar = /[A-Za-z0-9_$]/;
  let i = 0;
  const skipString = (start: number, quote: string): { next: number; value: string } => {
    let j = start + 1;
    let value = '';
    while (j < code.length) {
      const ch = code[j];
      if (ch === '\\') {
        const next = code[j + 1] ?? '';
        value += next === 'n' ? '\n' : next === 't' ? '\t' : next === 'r' ? '\r' : next;
        j += 2;
        continue;
      }
      if (ch === quote) return { next: j + 1, value };
      value += ch;
      j += 1;
    }
    return { next: code.length, value };
  };
  const skipTemplate = (start: number): number => {
    let j = start + 1;
    while (j < code.length) {
      const ch = code[j];
      if (ch === '\\') {
        j += 2;
        continue;
      }
      if (ch === '`') return j + 1;
      if (ch === '$' && code[j + 1] === '{') {
        let depth = 1;
        j += 2;
        while (j < code.length && depth > 0) {
          const inner = code[j] as string;
          if (inner === '"' || inner === "'") {
            j = skipString(j, inner).next;
            continue;
          }
          if (inner === '`') {
            j = skipTemplate(j);
            continue;
          }
          if (inner === '/' && code[j + 1] === '/') {
            while (j < code.length && code[j] !== '\n') j += 1;
            continue;
          }
          if (inner === '/' && code[j + 1] === '*') {
            j += 2;
            while (j < code.length && !(code[j] === '*' && code[j + 1] === '/')) j += 1;
            j += 2;
            continue;
          }
          if (inner === '{') depth += 1;
          else if (inner === '}') depth -= 1;
          j += 1;
        }
        continue;
      }
      j += 1;
    }
    return code.length;
  };
  const previous = (): Token | undefined => tokens[tokens.length - 1];
  const regexAllowed = (): boolean => {
    const prev = previous();
    if (!prev) return true;
    if (prev.kind === 'ident') {
      return ['return', 'case', 'throw', 'typeof', 'instanceof', 'in', 'of', 'void', 'delete', 'new', 'yield', 'await'].includes(prev.value);
    }
    if (prev.kind === 'punct') return ![')', ']', '}', '++', '--'].includes(prev.value);
    return false;
  };
  while (i < code.length) {
    const ch = code[i] as string;
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === '/' && code[i + 1] === '/') {
      i += 2;
      while (i < code.length && code[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && code[i + 1] === '*') {
      i += 2;
      while (i < code.length && !(code[i] === '*' && code[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const read = skipString(i, ch);
      tokens.push({ kind: 'string', value: read.value });
      i = read.next;
      continue;
    }
    if (ch === '`') {
      i = skipTemplate(i);
      continue;
    }
    if (ch === '/' && regexAllowed()) {
      let j = i + 1;
      let inClass = false;
      while (j < code.length) {
        const cur = code[j];
        if (cur === '\\') {
          j += 2;
          continue;
        }
        if (cur === '[') inClass = true;
        else if (cur === ']') inClass = false;
        else if (cur === '/' && !inClass) {
          j += 1;
          while (j < code.length && /[A-Za-z]/.test(code[j] as string)) j += 1;
          break;
        } else if (cur === '\n') {
          break;
        }
        j += 1;
      }
      i = j;
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1;
      while (j < code.length && identChar.test(code[j] as string)) j += 1;
      tokens.push({ kind: 'ident', value: code.slice(i, j) });
      i = j;
      continue;
    }
    tokens.push({ kind: 'punct', value: ch });
    i += 1;
  }
  return tokens;
}

function localImports(code: string): string[] {
  const tokens = tokenize(code);
  const specs = new Set<string>();
  const add = (spec: string | undefined): void => {
    if (spec !== undefined && (spec.startsWith('./') || spec.startsWith('../'))) specs.add(spec);
  };
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i] as Token;
    if (token.kind !== 'ident') continue;
    if (token.value === 'import') {
      const next = tokens[i + 1];
      if (next === undefined || next.value === '.') continue;
      if (next.value === '(') {
        const arg = tokens[i + 2];
        if (arg?.kind === 'string' && tokens[i + 3]?.value === ')') add(arg.value);
        continue;
      }
      if (next.kind === 'string') {
        add(next.value);
        continue;
      }
      for (let k = i + 1; k < tokens.length && k < i + 200; k += 1) {
        const cur = tokens[k] as Token;
        if (cur.kind === 'ident' && cur.value === 'from') {
          const target = tokens[k + 1];
          if (target?.kind === 'string') add(target.value);
          break;
        }
        if (cur.value === ';' || (cur.kind === 'ident' && cur.value === 'import')) break;
      }
      continue;
    }
    if (token.value === 'export') {
      let j = i + 1;
      const first = tokens[j];
      if (first?.value === '*') {
        j += 1;
        if (tokens[j]?.value === 'as') j += 2;
      } else if (first?.value === '{') {
        let depth = 1;
        j += 1;
        while (j < tokens.length && depth > 0) {
          const cur = tokens[j] as Token;
          if (cur.value === '{') depth += 1;
          else if (cur.value === '}') depth -= 1;
          j += 1;
        }
      } else {
        continue;
      }
      if (tokens[j]?.value === 'from' && tokens[j + 1]?.kind === 'string') {
        add((tokens[j + 1] as Token).value);
      }
      continue;
    }
    if (token.value === 'require' && tokens[i + 1]?.value === '(') {
      const arg = tokens[i + 2];
      if (arg?.kind === 'string' && tokens[i + 3]?.value === ')') add(arg.value);
    }
  }
  return [...specs].sort();
}

function serverAllowlist(
  dist: string,
  serverFiles: Map<string, Entry>,
  refusals: Refusal[],
): Set<string> {
  const allowed = new Set<string>();
  const serverDir = resolve(dist, 'server');
  const entryRel = 'server/entry.mjs';
  const entry = serverFiles.get(entryRel);
  if (!entry) {
    refusals.push({ path: entryRel, reason: 'server entry is missing' });
    return allowed;
  }
  const queue = [entryRel];
  while (queue.length > 0) {
    const rel = queue.shift() as string;
    if (allowed.has(rel)) continue;
    const file = serverFiles.get(rel);
    if (!file) continue;
    allowed.add(rel);
    for (const spec of localImports(readFileSync(file.abs, 'utf8'))) {
      const clean = spec.split(/[?#]/)[0] ?? spec;
      const target = resolve(dirname(file.abs), clean);
      const inside = target === serverDir || target.startsWith(`${serverDir}${sep}`);
      if (!inside) {
        refusals.push({ path: rel, reason: `imports outside the server output: ${spec}` });
        continue;
      }
      const targetRel = `server/${posix(relative(serverDir, target))}`;
      if (!serverFiles.has(targetRel)) {
        refusals.push({ path: rel, reason: `imports a missing file: ${spec}` });
        continue;
      }
      if (!allowed.has(targetRel)) queue.push(targetRel);
    }
  }
  return allowed;
}

/**
 * Verify a built `dist` before it is staged (K21). Returns every refusal with
 * its path and reason; a file's content is never read into a message.
 */
export function verify(dist: string, mode: Mode): Refusal[] {
  // Static-only rules (no SSR artifacts, the generation check) belong to ST1;
  // B3 implements the server branch and the rules common to both. This is a
  // named gap, not a branch that passes.
  if (mode !== 'server') {
    throw new Error(`verify: mode '${mode}' is not implemented in B3 (static verification belongs to ST1)`);
  }
  const root = resolve(dist);
  const refusals: Refusal[] = [];
  const entries = walk(root);
  const manifest = extractManifest(entries.filter((entry) => entry.rel.startsWith('server/')));
  if (!manifest) refusals.push({ path: root, reason: 'no build manifest found in dist/server' });

  const clientFiles = new Map<string, Entry>();
  const serverFiles = new Map<string, Entry>();
  for (const entry of entries) {
    const problem = commonProblem(entry.rel, entry.info);
    if (problem) {
      refusals.push({ path: entry.rel, reason: problem });
      continue;
    }
    if (!entry.info.isFile()) continue;
    if (entry.rel.startsWith('client/')) clientFiles.set(entry.rel, entry);
    else if (entry.rel.startsWith('server/')) serverFiles.set(entry.rel, entry);
    else refusals.push({ path: entry.rel, reason: 'not accounted for by the build manifest' });
  }

  const allowedClient = new Set<string>();
  if (manifest) {
    for (const asset of manifest.assets) {
      allowedClient.add(`client/${assetPath(asset, manifest.base)}`);
    }
  }
  const manifestRefs = new Set<string>();
  if (manifest) {
    for (const raw of manifest.refs) {
      const ref = serverRef(raw, manifest.base);
      if (ref !== null) manifestRefs.add(ref);
    }
  }
  for (const [rel] of clientFiles) {
    const publicPath = rel.slice('client/'.length);
    if (publicPath === '_strata' || publicPath.startsWith('_strata/')) {
      refusals.push({ path: rel, reason: 'reserved /_strata/* path before the witness' });
      continue;
    }
    if (manifest && !allowedClient.has(rel)) {
      refusals.push({ path: rel, reason: 'not accounted for by the build manifest' });
    }
  }

  const allowedServer = manifest ? serverAllowlist(root, serverFiles, refusals) : new Set<string>();
  for (const [rel] of serverFiles) {
    if (allowedServer.has(rel)) continue;
    if (manifestRefs.has(rel.slice('server/'.length))) continue;
    refusals.push({ path: rel, reason: 'not accounted for by the build manifest' });
  }

  const seen = new Set<string>();
  return refusals
    .filter((refusal) => {
      const key = `${refusal.path}\u0000${refusal.reason}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((left, right) => left.path.localeCompare(right.path) || left.reason.localeCompare(right.reason));
}

/** SHA-256 per file, sorted paths, for the receipt. */
export function checksums(dist: string): Checksum[] {
  const root = resolve(dist);
  const files: Checksum[] = [];
  for (const entry of walk(root)) {
    if (!entry.info.isFile()) {
      if (entry.info.isSymbolicLink()) throw new Error(`checksums: refusing symlink ${entry.rel}`);
      continue;
    }
    files.push({
      path: entry.rel,
      sha256: createHash('sha256').update(readFileSync(entry.abs)).digest('hex'),
    });
  }
  return files.sort((left, right) => left.path.localeCompare(right.path));
}

/** One digest over the sorted `path sha256` lines. */
export function checksumsDigest(files: readonly Checksum[]): string {
  const hash = createHash('sha256');
  for (const file of files) hash.update(`${file.path}\0${file.sha256}\n`);
  return hash.digest('hex');
}

/** Write the build's version witness: the one `/_strata/*` artifact file. */
export function witness(dist: string, buildId: string): string {
  if (!/^[A-Za-z0-9._-]+$/.test(buildId)) throw new Error(`witness: unsafe build id ${JSON.stringify(buildId)}`);
  const dir = join(dist, 'client', '_strata');
  mkdirSync(dir, { recursive: true, mode: 0o755 });
  const path = join(dir, 'build-id');
  writeFileSync(path, buildId, { encoding: 'utf8', flag: 'w' });
  chmodSync(path, 0o644);
  return path;
}

export interface ReceiptInput {
  dist: string;
  scratch: string;
  buildId: string;
  site: string;
  commit: string;
  mode: Mode;
  target: string;
}

function packageInfo(): { name: string; version: string } {
  const path = fileURLToPath(new URL('../package.json', import.meta.url));
  const parsed = JSON.parse(readFileSync(path, 'utf8')) as { name?: unknown; version?: unknown };
  if (typeof parsed.name !== 'string' || typeof parsed.version !== 'string') {
    throw new Error(`receipt: ${path} has no name or version`);
  }
  return { name: parsed.name, version: parsed.version };
}

function astroVersion(scratch: string): string {
  const path = join(scratch, 'node_modules', 'astro', 'package.json');
  const parsed = JSON.parse(readFileSync(path, 'utf8')) as { version?: unknown };
  if (typeof parsed.version !== 'string') throw new Error(`receipt: ${path} has no version`);
  return parsed.version;
}

/**
 * Write `<scratch>/receipt.json` outside the public tree (K21): pins, mode,
 * target, adapter and checksums. It contains no environment value.
 */
export function receipt(input: ReceiptInput): Receipt {
  const files = checksums(input.dist);
  const manifest = extractManifest(
    walk(resolve(input.dist)).filter((entry) => entry.rel.startsWith('server/') && entry.info.isFile()),
  );
  const result: Receipt = {
    build_id: input.buildId,
    site: input.site,
    commit: input.commit,
    mode: input.mode,
    target: input.target,
    package: packageInfo(),
    adapter: manifest?.adapterName || 'strata-bun',
    pins: { bun: Bun.version, astro: astroVersion(input.scratch) },
    checksums: { files: files.length, sha256: checksumsDigest(files) },
  };
  writeFileSync(join(input.scratch, 'receipt.json'), `${JSON.stringify(result, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
  return result;
}
