#!/usr/bin/env node
/**
 * Design v0.7 §2.6 rule 1: the migration history is immutable and named — a
 * migration file is never edited, renamed or removed once the release that adds
 * it has merged, applied or not, so one name is one SQL.
 *
 * The check runs on the exact tree a pull request would merge (`git merge-tree
 * --write-tree` of the protected base and the head) against the protected base
 * as it is at run time. It is a check on Git paths, blobs and file types and on
 * nothing else:
 *
 * 1. renames are detected first, in the unfiltered diff of the whole tree with
 *    rename detection on, before any path filter — a rename into or out of
 *    `migrations/` is refused;
 * 2. a base that moved under the candidate on a path the candidate also
 *    changed is refused (it would change an already merged path, as two pull
 *    requests adding the same path do);
 * 3. every path under `migrations/` the base carries is compared by path, blob
 *    and file type; the only additions permitted are new regular files.
 *
 * Usage:
 *   node scripts/migration-history.mjs --base origin/main [--head HEAD]
 *   node scripts/migration-history.mjs --fixtures    (its own refusals)
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const DIR = 'migrations';
const REGULAR = new Set(['100644', '100755']);

/**
 * Git's output with every byte as one character (`latin1`), so a path keeps its
 * bytes: read as UTF-8, two names that differ only in bytes it cannot decode
 * would become one key. `shown()` turns a path back into text for a message.
 */
function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'latin1', maxBuffer: 64 * 1024 * 1024 });
}

const shown = (path) => Buffer.from(path, 'latin1').toString('utf8');

/**
 * A tree's entries under `prefix`, as Map<path, {mode, blob}>. `-z`: each record
 * is NUL-terminated and its path is raw, never C-quoted, whatever its bytes.
 */
function entries(cwd, treeish, prefix) {
  const out = git(cwd, 'ls-tree', '-r', '-z', '--full-tree', treeish, '--', prefix);
  const map = new Map();
  for (const record of out.split('\0')) {
    if (!record) continue;
    const tab = record.indexOf('\t');
    const [mode, type, blob] = record.slice(0, tab).split(' ');
    map.set(record.slice(tab + 1), { mode, type, blob });
  }
  return map;
}

/** Paths changed between two revisions under `prefix`; both sides of a rename. */
function changedPaths(cwd, from, to, prefix) {
  const out = git(cwd, 'diff', '--name-only', '-z', '-M', from, to, '--', prefix);
  return new Set(out.split('\0').filter(Boolean));
}

/** The merge candidate's tree: what the pull request would actually merge. */
function candidateTree(cwd, base, head) {
  const merge = spawnSync('git', ['merge-tree', '--write-tree', base, head], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  // 0: merged; 1: written with conflicts, which the comparison below still reads
  // (a conflicting add/add shows up as a changed blob on a path the base carries).
  if (merge.status !== 0 && merge.status !== 1) {
    throw new Error(`git merge-tree failed (${merge.status}): ${merge.stderr.trim()}`);
  }
  const tree = merge.stdout.split('\n')[0].trim();
  if (!/^[0-9a-f]{40,64}$/.test(tree)) throw new Error(`git merge-tree wrote no tree: ${merge.stdout.slice(0, 200)}`);
  return tree;
}

/** Returns the refusal reasons; empty means the history is intact. */
export function check(cwd, base, head = 'HEAD') {
  const problems = [];
  const mergeBase = git(cwd, 'merge-base', base, head).trim();
  const baseTree = git(cwd, 'rev-parse', `${base}^{tree}`).trim();
  const tree = candidateTree(cwd, base, head);
  const handled = new Set();

  // 1. Renames, unfiltered, with rename detection on. `-z`: the status, then
  //    each path, as NUL-terminated raw strings, so a destination that Git
  //    would quote cannot leave the subtree test.
  const records = git(cwd, 'diff', '--name-status', '-z', '-M', '--no-ext-diff', base, tree).split('\0');
  let i = 0;
  while (records[i]) {
    const status = records[i++];
    const from = records[i++];
    if (!status.startsWith('R')) continue;
    const to = records[i++];
    const oldInside = from === DIR || from.startsWith(`${DIR}/`);
    const newInside = to === DIR || to.startsWith(`${DIR}/`);
    if (!oldInside && !newInside) continue;
    handled.add(from).add(to);
    problems.push(
      newInside && oldInside
        ? `rename inside ${DIR}/: ${shown(from)} -> ${shown(to)} (a name is one SQL; add a new file instead)`
        : newInside
          ? `rename into ${DIR}/: ${shown(from)} -> ${shown(to)}`
          : `rename out of ${DIR}/: ${shown(from)} -> ${shown(to)}`,
    );
  }

  // 2. A base that moved under the candidate on a path the candidate changed.
  const baseMoved = changedPaths(cwd, mergeBase, base, DIR);
  const headMoved = changedPaths(cwd, mergeBase, head, DIR);
  for (const path of headMoved) {
    if (!baseMoved.has(path)) continue;
    handled.add(path);
    problems.push(
      `stale base: ${shown(path)} changed on the base after the merge base and in this pull request`,
    );
  }

  // 3. Every path the base carries: same path, same blob, same file type.
  const before = entries(cwd, baseTree, DIR);
  const after = entries(cwd, tree, DIR);
  for (const [path, entry] of before) {
    if (handled.has(path)) continue;
    const now = after.get(path);
    if (!now) {
      problems.push(`deleted path: ${shown(path)}`);
      continue;
    }
    if (now.mode !== entry.mode) problems.push(`file type changed: ${shown(path)} (${entry.mode} -> ${now.mode})`);
    else if (now.blob !== entry.blob) problems.push(`changed blob: ${shown(path)}`);
  }
  for (const [path, entry] of after) {
    if (before.has(path) || handled.has(path)) continue;
    if (!REGULAR.has(entry.mode)) problems.push(`addition is not a regular file: ${shown(path)} (${entry.mode})`);
  }

  return problems;
}

/* ---- Fixtures: the five refusals the design names and the ones review found, each built and reported. ---- */

const FIXTURES = [
  'changed blob',
  'deleted path',
  'rename into the subtree',
  'rename into the subtree under a quoted name',
  'a changed blob under a name UTF-8 cannot decode',
  'rename out of the subtree',
  'stale base',
];

function repoAt(root) {
  const dir = join(root, 'repo');
  mkdirSync(dir, { recursive: true });
  const run = (...args) => git(dir, ...args);
  run('init', '-q', '-b', 'main');
  run('config', 'user.name', 'fixtures');
  run('config', 'user.email', 'fixtures@example.invalid');
  run('config', 'commit.gpgsign', 'false');
  return { dir, run };
}

function write(dir, path, body) {
  const full = join(dir, path);
  mkdirSync(join(full, '..'), { recursive: true });
  writeFileSync(full, body);
}

function commit(run, message) {
  run('add', '-A');
  run('commit', '-q', '-m', message);
}

function fixtures() {
  const root = mkdtempSync(join(tmpdir(), 'strata-migration-history-'));
  const cases = [];
  const build = (name, setup) => {
    const dir = join(root, name.replace(/[^a-z]+/g, '-'));
    mkdirSync(dir, { recursive: true });
    const { dir: repo, run } = repoAt(dir);
    const expected = setup(repo, run);
    cases.push({ name, repo, expected });
  };

  build('changed blob', (repo, run) => {
    write(repo, 'migrations/0001_init.sql', 'SELECT 1;\n');
    commit(run, 'base');
    run('checkout', '-q', '-b', 'candidate');
    write(repo, 'migrations/0001_init.sql', 'SELECT 2;\n');
    commit(run, 'edit a merged migration');
    return 'changed blob';
  });

  build('deleted path', (repo, run) => {
    write(repo, 'migrations/0001_init.sql', 'SELECT 1;\n');
    commit(run, 'base');
    run('checkout', '-q', '-b', 'candidate');
    run('rm', '-q', 'migrations/0001_init.sql');
    commit(run, 'delete a merged migration');
    return 'deleted path';
  });

  build('rename into the subtree', (repo, run) => {
    write(repo, 'docs/notes.md', 'notes\n');
    commit(run, 'base');
    run('checkout', '-q', '-b', 'candidate');
    mkdirSync(join(repo, 'migrations'), { recursive: true });
    run('mv', 'docs/notes.md', 'migrations/0002_notes.sql');
    commit(run, 'rename a file into the migration history');
    return 'rename into';
  });

  // Review (PR #28): Git C-quotes a non-ASCII path by default (core.quotePath),
  // so this destination used to leave the rename loop without matching the
  // migrations/ prefix, and passed as a new regular file.
  build('rename into the subtree under a quoted name', (repo, run) => {
    write(repo, 'docs/notes.md', 'notes\n');
    commit(run, 'base');
    run('checkout', '-q', '-b', 'candidate');
    mkdirSync(join(repo, 'migrations'), { recursive: true });
    run('mv', 'docs/notes.md', 'migrations/0002_\u00e9.sql');
    commit(run, 'rename a file into the migration history under a non-ASCII name');
    return 'rename into';
  });

  // Review (PR #28): read as UTF-8, two names that differ only in bytes it
  // cannot decode became one key, so an edit to the one that sorted first was
  // compared against the other and passed.
  build('a changed blob under a name UTF-8 cannot decode', (repo, run) => {
    const raw = (byte) =>
      Buffer.concat([Buffer.from(`${repo}/migrations/0002_`), Buffer.from([byte]), Buffer.from('.sql')]);
    mkdirSync(join(repo, 'migrations'), { recursive: true });
    writeFileSync(raw(0xfe), 'SELECT 254;\n');
    writeFileSync(raw(0xff), 'SELECT 255;\n');
    commit(run, 'base');
    run('checkout', '-q', '-b', 'candidate');
    writeFileSync(raw(0xfe), 'SELECT 2;\n');
    commit(run, 'edit one of two migrations whose names differ by one byte');
    return 'changed blob';
  });

  build('rename out of the subtree', (repo, run) => {
    write(repo, 'migrations/0001_init.sql', 'SELECT 1;\n');
    commit(run, 'base');
    run('checkout', '-q', '-b', 'candidate');
    mkdirSync(join(repo, 'docs'), { recursive: true });
    run('mv', 'migrations/0001_init.sql', 'docs/0001_init.sql');
    commit(run, 'rename a merged migration out of the history');
    return 'rename out';
  });

  build('stale base', (repo, run) => {
    write(repo, 'README.md', 'base\n');
    commit(run, 'merge base');
    run('checkout', '-q', '-b', 'candidate');
    write(repo, 'migrations/0009_pushed.sql', 'SELECT 9; -- candidate\n');
    commit(run, 'candidate adds 0009');
    run('checkout', '-q', 'main');
    write(repo, 'migrations/0009_pushed.sql', 'SELECT 9; -- merged first\n');
    commit(run, 'another pull request added 0009 first');
    run('checkout', '-q', 'candidate');
    return 'stale base';
  });

  let failed = false;
  for (const { name, repo, expected } of cases) {
    const problems = check(repo, 'main', 'candidate');
    const refusal = problems.find((problem) => problem.includes(expected));
    if (refusal) console.log(`- ✅ ${name}: refused — ${refusal}`);
    else {
      console.log(`- ❌ ${name}: NOT refused (got ${problems.length === 0 ? 'a pass' : problems.join('; ')})`);
      failed = true;
    }
  }
  if (!failed && cases.length !== FIXTURES.length) {
    console.log(`- ❌ ${cases.length} fixtures ran, ${FIXTURES.length} expected`);
    failed = true;
  }
  rmSync(root, { recursive: true, force: true });
  if (failed) process.exit(1);
  console.log(`✅ all ${cases.length} fixtures are refused`);
}

/* ---- Entry point ---- */

const argv = process.argv.slice(2);
const option = (name, fallback) => {
  const index = argv.indexOf(`--${name}`);
  return index === -1 ? fallback : argv[index + 1];
};

if (argv.includes('--fixtures')) {
  fixtures();
} else {
  const base = option('base', 'origin/main');
  const head = option('head', 'HEAD');
  const problems = check(process.cwd(), base, head);
  if (problems.length > 0) {
    for (const problem of problems) console.error(`refused: ${problem}`);
    console.error(`migration history: ${problems.length} refusal(s)`);
    process.exit(1);
  }
  const count = entries(process.cwd(), `${base}^{tree}`, DIR).size;
  console.log(`migration history: ok (${count} path(s) under ${DIR}/ compared with ${base})`);
}
