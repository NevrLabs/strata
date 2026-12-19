#!/usr/bin/env bun
/**
 * `strata` (design v0.8 §7.1): the command table — `login` and `build`, manual
 * argument parsing, `--help`, exit 0 success / 1 refusal / 2 usage. No shell:
 * every child is `Bun.spawn` with a fixed argv, and one cleanup path runs on
 * normal exit, failure, SIGINT and SIGTERM.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { defaultBuildId, runBuild } from './build';
import { login } from './login';
import { runCleanup } from './proc';
import { resolveHead } from './source';

const USAGE = `strata — Strata's CLI (design v0.8 §7.1)

Usage:
  strata login [--control-plane <url>]
  strata build --site <slug> --source <checkout> [--commit <sha>]
               [--target docker] [--runner local] [--build-id <id>]
               [--env-file <path>]
  strata --version
  strata --help

Bun is the only runtime. Exit codes: 0 success, 1 refusal, 2 usage.`;

type FlagValue = string | true;

class UsageError extends Error {}

function packageVersion(): string {
  const path = fileURLToPath(new URL('../package.json', import.meta.url));
  const parsed = JSON.parse(readFileSync(path, 'utf8')) as { version?: unknown };
  return typeof parsed.version === 'string' ? parsed.version : '0.0.0';
}

function parseFlags(argv: readonly string[], known: ReadonlySet<string>): { flags: Map<string, FlagValue>; positionals: string[] } {
  const flags = new Map<string, FlagValue>();
  const positionals: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index] as string;
    if (!token.startsWith('--')) {
      positionals.push(token);
      continue;
    }
    const equals = token.indexOf('=');
    const name = equals >= 0 ? token.slice(0, equals) : token;
    if (!known.has(name)) throw new UsageError(`unknown option ${name}`);
    if (equals >= 0) {
      flags.set(name, token.slice(equals + 1));
      continue;
    }
    if (name === '--help' || name === '--version') {
      flags.set(name, true);
      continue;
    }
    const value = argv[index + 1];
    if (value === undefined || value.startsWith('--')) throw new UsageError(`--${name.slice(2)} needs a value`);
    flags.set(name, value);
    index += 1;
  }
  return { flags, positionals };
}

const flagString = (flags: Map<string, FlagValue>, name: string): string | undefined => {
  const value = flags.get(name);
  return typeof value === 'string' ? value : undefined;
};

async function main(argv: readonly string[]): Promise<number> {
  if (argv.length === 0 || argv[0] === '--help' || argv[0] === '-h' || argv[0] === 'help') {
    console.log(USAGE);
    return 0;
  }
  if (argv[0] === '--version' || argv[0] === '-v') {
    console.log(packageVersion());
    return 0;
  }
  const command = argv[0];
  const rest = argv.slice(1);
  try {
    if (command === 'login') {
      const { flags, positionals } = parseFlags(rest, new Set(['--control-plane', '--help']));
      if (flags.has('--help')) {
        console.log(USAGE);
        return 0;
      }
      if (positionals.length > 0) throw new UsageError(`unexpected argument ${positionals[0]}`);
      const result = await login({ controlPlane: flagString(flags, '--control-plane') });
      console.log(`signed in; token stored at ${result.config_path}`);
      return 0;
    }
    if (command === 'build') {
      if (rest[0] === 'status' || rest[0] === 'log' || rest[0] === 'receipt') {
        throw new Error(`strata build ${rest[0]} is not implemented in B3; R2's control-plane routes bring it`);
      }
      const { flags, positionals } = parseFlags(
        rest,
        new Set([
          '--site',
          '--source',
          '--commit',
          '--target',
          '--runner',
          '--build-id',
          '--env-file',
          '--help',
        ]),
      );
      if (flags.has('--help')) {
        console.log(USAGE);
        return 0;
      }
      if (positionals.length > 0) throw new UsageError(`unexpected argument ${positionals[0]}`);
      const site = flagString(flags, '--site');
      const source = flagString(flags, '--source');
      if (site === undefined || site.trim() === '') throw new UsageError('--site is required');
      if (source === undefined || source.trim() === '') throw new UsageError('--source is required');
      const target = flagString(flags, '--target') ?? 'docker';
      const runner = flagString(flags, '--runner') ?? 'local';
      if (!['docker', 's3', 'cloudflare'].includes(target)) throw new UsageError(`unknown --target '${target}'`);
      if (!['local', 'hosted'].includes(runner)) throw new UsageError(`unknown --runner '${runner}'`);
      const buildId = flagString(flags, '--build-id') ?? defaultBuildId();
      console.error(`build id: ${buildId}`);

      const commitOption = flagString(flags, '--commit');
      const expected = commitOption !== undefined ? commitOption : await resolveHead(source);
      const result = await runBuild(
        {
          site,
          source,
          source_commit: expected,
          target,
          runner,
          mode: 'server',
          build_id: buildId,
          env_file: flagString(flags, '--env-file'),
        },
        { log: (line) => console.error(line) },
      );
      const output =
        result.deploy !== undefined ? { ...result.receipt, deploy: result.deploy } : result.receipt;
      console.log(JSON.stringify(output));
      return 0;
    }
    throw new UsageError(`unknown command '${String(command)}'`);
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(`strata: ${error.message}`);
      console.error('Run `strata --help` for usage.');
      return 2;
    }
    console.error(`strata: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

let shuttingDown = false;

/** F5: one cleanup path for normal exit, failure and both signals. */
async function finish(code: number): Promise<never> {
  if (shuttingDown) return new Promise<never>(() => undefined);
  shuttingDown = true;
  let exitCode = code;
  try {
    await runCleanup();
  } catch (error) {
    console.error(`strata: cleanup failed: ${error instanceof Error ? error.message : String(error)}`);
    exitCode = 1;
  }
  return process.exit(exitCode);
}

process.on('SIGINT', () => {
  process.exit(130);
});
process.on('SIGTERM', () => {
  process.exit(143);
});

const code = await main(process.argv.slice(2));
await finish(code);
