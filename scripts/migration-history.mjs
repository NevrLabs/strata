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
 *    and file type; the only additions permitted are new regular files;
 * 4. a merge that conflicts is refused: its tree is a diagnostic, not a
 *    candidate.
 *
 * The head is the pull request's tip, never the merge commit a pull request
 * checkout is made of. That commit merged an older base; merged with the
 * current base again, it can carry the pull request's edit into a path the
 * base has since moved (review, PR #28).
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

/**
 * Paths that differ between two revisions under `prefix`. A rename appears as
 * its destination alone (its source only when that lies under `prefix` too),
 * which is why rule 1 reads the whole tree and rule 3 the old paths.
 */
function changedPaths(cwd, from, to, prefix) {
  const out = git(cwd, 'diff', '--name-only', '-z', '-M', from, to, '--', prefix);
  return new Set(out.split('\0').filter(Boolean));
}

/** The merge candidate's tree: what the pull request would actually merge.
 *  A conflicting merge writes a diagnostic tree; its paths come back as `conflicts`. */
function candidateTree(cwd, base, head) {
  const merge = spawnSync('git', ['merge-tree', '--write-tree', '-z', base, head], {
    cwd,
    encoding: 'latin1',
    maxBuffer: 64 * 1024 * 1024,
  });
  // 0: merged. 1: conflicts; the records after the tree name them, two per path.
  if (merge.status !== 0 && merge.status !== 1) {
    throw new Error(`git merge-tree failed (${merge.status}): ${merge.stderr.trim()}`);
  }
  const records = merge.stdout.split('\0');
  const tree = records[0].trim();
  if (!/^[0-9a-f]{40,64}$/.test(tree)) throw new Error(`git merge-tree wrote no tree: ${merge.stdout.slice(0, 200)}`);
  const conflicts = new Set();
  for (const record of records.slice(1)) {
    if (record === '') break;
    conflicts.add(record.slice(record.indexOf('\t') + 1));
  }
  // Git's own status is the verdict: a conflict need not name a file.
  return { tree, conflicted: merge.status === 1, conflicts: [...conflicts] };
}

/** Returns the refusal reasons; empty means the history is intact. */
export function check(cwd, base, head = 'HEAD') {
  const problems = [];
  const mergeBase = git(cwd, 'merge-base', base, head).trim();
  const baseTree = git(cwd, 'rev-parse', `${base}^{tree}`).trim();
  const handled = new Set();

  // 2. A base that moved under the candidate on a path the candidate changed.
  //    Read before the merge: two pull requests adding one path is both this and
  //    a conflict, and this names the path.
  const baseMoved = changedPaths(cwd, mergeBase, base, DIR);
  const headMoved = changedPaths(cwd, mergeBase, head, DIR);
  for (const path of headMoved) {
    if (!baseMoved.has(path)) continue;
    handled.add(path);
    problems.push(
      `stale base: ${shown(path)} changed on the base after the merge base and in this pull request`,
    );
  }

  const { tree, conflicted, conflicts } = candidateTree(cwd, base, head);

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

  // 4. A conflicting merge is no candidate: the tree is Git's diagnostic. The
  //    status decides; the paths are named when Git names them.
  if (conflicted) {
    problems.push(
      conflicts.length
        ? `merge conflict in ${conflicts.map(shown).join(', ')}: the candidate has no exact tree`
        : 'merge conflict (Git names no file): the candidate has no exact tree',
    );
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
  'a pull request tip whose stale merge commit passes',
  'a merge conflict over the migration directory',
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
    const wanted = setup(repo, run);
    // A string is the refusal expected of `candidate`; an object also names the
    // ref that must NOT be refused for it, when the fixture is about which
    // commit is the head.
    cases.push({
      name,
      repo,
      expected: typeof wanted === 'string' ? wanted : wanted.expected,
      contrast: typeof wanted === 'string' ? undefined : wanted.contrast,
    });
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

  // Review (PR #28): a pull request checkout is GitHub's merge of an OLD base
  // and the tip. Merged with the new main again, that commit passes while the
  // tip's edit is carried into a migration the base moved: only the tip is
  // refused, so only the tip may be the head.
  build('a pull request tip whose stale merge commit passes', (repo, run) => {
    write(repo, 'docs/q', 'A\n');
    commit(run, 'ancestor');
    run('checkout', '-q', '-b', 'candidate');
    write(repo, 'docs/q', 'B\n');
    write(repo, 'unrelated.txt', 'x\n');
    commit(run, 'the pull request edits docs/q');
    run('checkout', '-q', 'main');
    write(repo, 'docs/q', 'B\n');
    commit(run, 'the old main makes the same edit');
    run('checkout', '-q', '-b', 'merged');
    run('merge', '-q', '--no-ff', '--no-edit', 'candidate');
    run('checkout', '-q', 'main');
    run('rm', '-q', 'docs/q');
    write(repo, 'migrations/0002_new.sql', 'A\n');
    commit(run, 'the new main moves the file into the migration history');
    return { expected: 'changed blob', contrast: 'merged' };
  });

  // Review (PR #28): a conflict is refused by Git's status, whatever paths it
  // names. Here main has turned `migrations/` itself into a file.
  build('a merge conflict over the migration directory', (repo, run) => {
    write(repo, 'README.md', 'base\n');
    commit(run, 'base');
    run('checkout', '-q', '-b', 'candidate');
    write(repo, 'migrations/0002.sql', 'SELECT 2;\n');
    commit(run, 'candidate adds a migration');
    run('checkout', '-q', 'main');
    write(repo, 'migrations', 'not a directory\n');
    commit(run, 'main makes migrations a file');
    return 'merge conflict';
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
  for (const { name, repo, expected, contrast } of cases) {
    const problems = check(repo, 'main', 'candidate');
    const refusal = problems.find((problem) => problem.includes(expected));
    if (refusal && contrast) {
      // The fixture is about which commit is the head: the other one must pass outright.
      const stale = check(repo, 'main', contrast);
      if (stale.length) {
        console.log(`- ❌ ${name}: \`${contrast}\` is refused as well (${stale.join('; ')}), so the fixture no longer shows why the tip is the head`);
        failed = true;
        continue;
      }
    }
    if (refusal) console.log(`- ✅ ${name}: refused — ${refusal}${contrast ? ` (\`${contrast}\`, the merge with the old base, passes)` : ''}`);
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
  const headId = git(process.cwd(), 'rev-parse', '--short', head).trim();
  console.log(`migration history: ok (${count} path(s) under ${DIR}/ compared with ${base}, head ${headId})`);
}
