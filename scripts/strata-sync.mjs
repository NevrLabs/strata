#!/usr/bin/env node
/**
 * Push sync client (P7): send a docs directory to Strata from a GitHub Action.
 * Dependency-free, Node 20. Collects every *.md under --dir (dot-directories
 * skipped), sends them in requests of at most 50 files and 8 MB, then repeats
 * the finish request until `remaining` is 0. Exits non-zero on any HTTP error or per-file error;
 * conflicts are reported and do not fail the run.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] !== undefined ? args[index + 1] : fallback;
};

const url = option('--url');
const dir = option('--dir', 'docs/');
const prefix = option('--prefix', '');
const head = option('--head', process.env.GITHUB_SHA ?? '');
const tokenEnv = option('--token-env', 'STRATA_SYNC_TOKEN');
const token = process.env[tokenEnv];

if (!url) {
  console.error('strata-sync: --url is required');
  process.exit(2);
}
if (!token) {
  console.error(`strata-sync: the environment variable ${tokenEnv} is empty`);
  process.exit(2);
}

const base = dir.endsWith('/') ? dir.slice(0, -1) : dir;
const prefixSlash = prefix === '' || prefix === '/' ? '' : prefix.endsWith('/') ? prefix : `${prefix}/`;

// **/*.md under the dir, dot-directories skipped, stable order.
const collect = (sub) =>
  readdirSync(join(base, sub), { withFileTypes: true }).flatMap((entry) => {
    if (entry.name.startsWith('.')) return [];
    const rel = sub ? `${sub}/${entry.name}` : entry.name;
    if (entry.isDirectory()) return collect(rel);
    return entry.name.endsWith('.md') ? [rel] : [];
  });

let files = [];
try {
  files = collect('');
} catch (error) {
  console.error(`strata-sync: cannot read ${dir}: ${error.message}`);
  process.exit(2);
}
files.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

// The repo path (what the source's prefix/glob see) and the wiki page path it
// becomes: index.md maps to its directory, like the pull.
const repoPath = (rel) => prefixSlash + rel;
const pagePath = (rel) => {
  const segments = rel.slice(0, -3).split('/').filter(Boolean);
  if (segments[segments.length - 1] === 'index') segments.pop();
  return `/${segments.join('/')}`;
};

const post = (body) =>
  fetch(`${url.replace(/\/+$/, '')}/_strata/sync/push`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      'user-agent': 'strata-wiki-sync',
    },
    body: JSON.stringify(body),
  });

// The server refuses a push over 8 MB or over 50 files. A request is closed at
// whichever limit comes first, measured on the JSON as sent (R-P7 m3).
const MAX_PUSH_BYTES = 8 * 1024 * 1024;
const MAX_FILES = 50;

// Why the server refused: its reason, from the body. Never a header: the token
// is in one of them.
const reason = async (response) => {
  const text = await response.text();
  try {
    return JSON.parse(text).error ?? text.slice(0, 300);
  } catch {
    return text.slice(0, 300);
  }
};

let failed = false;
let chunk = [];
// The body is `{ head, files: [...] }`: the count includes that envelope, or a
// chunk can land just over the server's limit (R2-P7 N4).
const ENVELOPE = Buffer.byteLength(JSON.stringify({ head, files: [] }));
let bytes = ENVELOPE;

const send = async () => {
  const response = await post({ head, files: chunk });
  if (!response.ok) {
    console.error(`strata-sync: push failed: HTTP ${response.status}: ${await reason(response)}`);
    process.exit(1);
  }
  const result = await response.json();
  console.log(
    `strata-sync: ${chunk.length} files: ${result.applied} applied, ${result.unchanged} unchanged, ${result.conflicts.length} conflicts, ${result.errors.length} errors`,
  );
  for (const conflict of result.conflicts) console.warn(`strata-sync: conflict at ${conflict} (the web page was kept)`);
  if (result.errors.length > 0) {
    failed = true;
    for (const error of result.errors) console.error(`strata-sync: ${error.path}: ${error.reason}`);
  }
  chunk = [];
  bytes = ENVELOPE;
};

for (const rel of files) {
  const entry = { path: repoPath(rel), body: readFileSync(join(base, rel), 'utf8') };
  // One byte over for the comma that separates two entries.
  const size = Buffer.byteLength(JSON.stringify(entry)) + 1;
  if (chunk.length > 0 && (chunk.length === MAX_FILES || bytes + size > MAX_PUSH_BYTES)) await send();
  chunk.push(entry);
  bytes += size;
}
if (chunk.length > 0) await send();

// An empty collection is a true empty tree, never a partial listing. It archives
// every page of the source, so the server takes it only from a source whose
// operator allowed that (R-P7 M4).
if (files.length === 0) console.warn(`strata-sync: no *.md files under ${dir}`);
const paths = files.map(pagePath);
const allowEmpty = files.length === 0;
let remaining = 1;
while (remaining > 0) {
  const response = await post({ head, done: true, paths, ...(allowEmpty ? { allowEmpty: true } : {}) });
  if (!response.ok) {
    console.error(`strata-sync: finish failed: HTTP ${response.status}: ${await reason(response)}`);
    process.exit(1);
  }
  const result = await response.json();
  console.log(`strata-sync: finish: ${result.archived} archived, ${result.remaining} remaining`);
  remaining = result.remaining;
  if (result.archived === 0 && remaining > 0) {
    console.error('strata-sync: the server archived nothing; giving up');
    process.exit(1);
  }
}

process.exit(failed ? 1 : 0);
