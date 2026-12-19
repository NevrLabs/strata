/**
 * B3: the checkout contract — a clean git repo at the pinned commit, with a
 * tracked `bun.lock` and no tracked `.env*`/`.dev.vars*`; only the archive
 * enters the scratch.
 */
import { describe, expect, it } from 'bun:test';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { runCommand } from '../../cli/proc';
import { archiveSource, checkSource } from '../../cli/source';

async function git(dir: string, ...args: string[]): Promise<string> {
  const result = await runCommand(['git', '-C', dir, ...args]);
  if (result.code !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr || result.stdout}`);
  return result.stdout;
}

async function repoWith(files: Record<string, string>): Promise<{ dir: string; commit: string }> {
  const dir = mkdtempSync(join(tmpdir(), 'strata-cli-source-'));
  await git(dir, 'init', '-q');
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content);
  await git(dir, 'add', '-A');
  await git(dir, '-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'init');
  const commit = (await git(dir, 'rev-parse', 'HEAD')).trim();
  return { dir, commit };
}

async function refusal(source: string, commit?: string): Promise<string> {
  try {
    await checkSource(source, commit);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error(`expected checkSource to refuse ${source}`);
}

describe('B3 source contract', () => {
  it('accepts a clean checkout with a tracked bun.lock and archives only tracked files', async () => {
    const { dir, commit } = await repoWith({
      'package.json': '{"name":"demo","private":true}\n',
      'bun.lock': '{}\n',
      '.gitignore': 'ignored.txt\n',
    });
    const scratch = mkdtempSync(join(tmpdir(), 'strata-cli-source-scratch-'));
    try {
      writeFileSync(join(dir, 'ignored.txt'), 'ignored\n');
      const checked = await checkSource(dir);
      expect(checked.commit).toBe(commit);
      await archiveSource(checked, scratch);
      expect(existsSync(join(scratch, 'package.json'))).toBe(true);
      expect(existsSync(join(scratch, 'bun.lock'))).toBe(true);
      expect(existsSync(join(scratch, 'ignored.txt'))).toBe(false);
      expect(existsSync(join(scratch, '.git'))).toBe(false);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses a dirty working tree', async () => {
    const { dir } = await repoWith({ 'package.json': '{"name":"demo"}\n', 'bun.lock': '{}\n' });
    try {
      writeFileSync(join(dir, 'package.json'), '{"name":"changed"}\n');
      expect(await refusal(dir)).toMatch(/dirty/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses a wrong or unknown commit', async () => {
    const { dir, commit } = await repoWith({ 'package.json': '{"name":"demo"}\n', 'bun.lock': '{}\n' });
    try {
      writeFileSync(join(dir, 'second.txt'), 'second\n');
      await git(dir, 'add', '-A');
      await git(dir, '-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'second');
      expect(await refusal(dir, commit)).toMatch(/not the expected commit/);
      expect(await refusal(dir, 'f'.repeat(40))).toMatch(/does not contain commit/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses a checkout without a tracked bun.lock', async () => {
    const { dir } = await repoWith({ 'package.json': '{"name":"demo"}\n' });
    try {
      expect(await refusal(dir)).toMatch(/bun\.lock is not tracked/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses a tracked .dev.vars or .env file', async () => {
    const devVars = await repoWith({ 'package.json': '{"name":"demo"}\n', 'bun.lock': '{}\n', '.dev.vars': 'SECRET=1\n' });
    try {
      expect(await refusal(devVars.dir)).toMatch(/tracked credential file \.dev\.vars/);
    } finally {
      rmSync(devVars.dir, { recursive: true, force: true });
    }
    const envFile = await repoWith({ 'package.json': '{"name":"demo"}\n', 'bun.lock': '{}\n', '.env.local': 'SECRET=1\n' });
    try {
      expect(await refusal(envFile.dir)).toMatch(/tracked credential file \.env\.local/);
    } finally {
      rmSync(envFile.dir, { recursive: true, force: true });
    }
  });
});
