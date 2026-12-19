/**
 * The checkout contract (design v0.8 §7.3 steps 1–2): a clean git checkout at
 * the pinned commit, with a tracked `bun.lock` and no tracked credential file;
 * the source tree enters the scratch only through `git archive <commit>`.
 */
import { lstatSync, unlinkSync } from 'node:fs';
import type { Stats } from 'node:fs';
import { join, resolve } from 'node:path';

import { runCommand } from './proc';

export interface SourceCheck {
  source: string;
  commit: string;
}

const CREDENTIAL_FILE = /^(?:\.env|\.dev\.vars)/;
const CREDENTIAL_CONFIGS = new Set([
  '.npmrc',
  '.yarnrc',
  '.yarnrc.yml',
  '.netrc',
  '.git-credentials',
  '.gitconfig',
  'bunfig.toml',
]);
const FULL_SHA = /^[0-9a-f]{40}$/;

async function git(source: string, args: readonly string[]): Promise<string> {
  const result = await runCommand(['git', '-C', source, ...args]);
  if (result.code !== 0) {
    const detail = (result.stderr || result.stdout).trim().split('\n')[0] ?? '';
    throw new Error(`git ${args[0]} failed in ${source}${detail ? `: ${detail}` : ''}`);
  }
  return result.stdout;
}

/** The checkout's HEAD sha, before the row's commit default is set. */
export async function resolveHead(source: string): Promise<string> {
  const root = resolve(source);
  const head = (await git(root, ['rev-parse', '--verify', 'HEAD^{commit}'])).trim();
  if (!FULL_SHA.test(head)) throw new Error(`not a git checkout at ${root}: no HEAD commit`);
  return head;
}

/** Validate the checkout against the row's commit; returns the commit sha. */
export async function checkSource(source: string, expectedCommit?: string): Promise<SourceCheck> {
  const root = resolve(source);
  if ((await git(root, ['rev-parse', '--is-inside-work-tree'])).trim() !== 'true') {
    throw new Error(`not a git checkout: ${root}`);
  }
  const top = resolve((await git(root, ['rev-parse', '--show-toplevel'])).trim());
  if (top !== root) throw new Error(`the source must be the repository root, not ${root} inside ${top}`);

  const head = (await git(root, ['rev-parse', '--verify', 'HEAD^{commit}'])).trim();
  if (!FULL_SHA.test(head)) throw new Error(`not a git checkout at ${root}: no HEAD commit`);
  if (expectedCommit !== undefined) {
    if (!FULL_SHA.test(expectedCommit)) {
      throw new Error(`expected commit ${JSON.stringify(expectedCommit)} is not a full 40-hex SHA`);
    }
    let resolved: string;
    try {
      resolved = (await git(root, ['rev-parse', '--verify', `${expectedCommit}^{commit}`])).trim();
    } catch {
      throw new Error(`the checkout does not contain commit ${expectedCommit}`);
    }
    if (resolved !== head) {
      throw new Error(`the checkout HEAD ${head} is not the expected commit ${resolved}`);
    }
  }

  const status = (await git(root, ['status', '--porcelain'])).trim();
  if (status !== '') {
    const first = status.split('\n')[0] ?? status;
    throw new Error(`the checkout is dirty (${first}); commit or stash before building`);
  }

  // NUL-delimited records: a quoted name is never split.
  const lockEntry = (await git(root, ['ls-tree', '-z', head, '--', 'bun.lock'])).split('\0').filter(Boolean)[0];
  if (lockEntry === undefined) throw new Error(`bun.lock is not tracked at commit ${head}`);
  const lockMode = lockEntry.split(' ')[0] ?? '';
  if (lockMode === '120000') throw new Error(`bun.lock is a symlink at commit ${head}`);
  if (!lockMode.startsWith('100')) throw new Error(`bun.lock is not a regular file at commit ${head}`);

  const files = (await git(root, ['ls-tree', '-r', '-z', '--name-only', head])).split('\0').filter(Boolean);
  for (const file of files) {
    const base = file.split('/').pop() ?? file;
    if (CREDENTIAL_FILE.test(base)) {
      throw new Error(`tracked credential file ${file} at commit ${head} is not allowed in a build source`);
    }
    if (CREDENTIAL_CONFIGS.has(base)) {
      throw new Error(`tracked credential config ${file} at commit ${head} is not allowed in a build source`);
    }
  }
  return { source: root, commit: head };
}

/** Extract the committed tree into the scratch (never untracked or ignored files). */
export async function archiveSource(check: SourceCheck, scratch: string): Promise<void> {
  const archivePath = join(scratch, '.strata-source.tar');
  try {
    const archived = await runCommand([
      'git',
      '-C',
      check.source,
      'archive',
      '--format=tar',
      `--output=${archivePath}`,
      check.commit,
    ]);
    if (archived.code !== 0) {
      const detail = (archived.stderr || archived.stdout).trim().split('\n')[0] ?? '';
      throw new Error(`git archive failed for ${check.commit}${detail ? `: ${detail}` : ''}`);
    }
    const extracted = await runCommand(['tar', '-xf', archivePath, '-C', scratch]);
    if (extracted.code !== 0) {
      const detail = (extracted.stderr || extracted.stdout).trim().split('\n')[0] ?? '';
      throw new Error(`could not extract the source archive${detail ? `: ${detail}` : ''}`);
    }
  } finally {
    try {
      unlinkSync(archivePath);
    } catch {
      // Already absent after a failed archive.
    }
  }
  // A tracked name proves nothing: export-ignore, a symlink or an empty file
  // must stop the build before the install.
  const lockPath = join(scratch, 'bun.lock');
  let info: Stats;
  try {
    info = lstatSync(lockPath);
  } catch {
    throw new Error(`bun.lock is missing after git archive (export-ignore?) at ${check.commit}`);
  }
  if (info.isSymbolicLink()) throw new Error(`the extracted bun.lock is a symlink at ${check.commit}`);
  if (!info.isFile()) throw new Error(`the extracted bun.lock is not a regular file at ${check.commit}`);
  if (info.size === 0) throw new Error(`the extracted bun.lock is empty at ${check.commit}`);
}
