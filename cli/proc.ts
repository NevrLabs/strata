/**
 * The CLI's one child-process shape (design v0.8 §7.1, §7.3 step 2): fixed
 * argv through `Bun.spawn`, no shell, an explicit minimal environment, one
 * active child and one cleanup path for normal exit, failure and signals.
 */
import { basename, resolve } from 'node:path';

export interface RunOptions {
  cwd?: string;
  env?: Record<string, string | undefined>;
}

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** `${TMPDIR:-/tmp}` as one absolute path. */
export function tmpBase(): string {
  const value = process.env.TMPDIR;
  return resolve(value && value !== '' ? value : '/tmp');
}

/**
 * The minimal environment for a child: PATH and HOME, plus the one group of
 * variables the tool needs when the user set them (`GIT_*` for git,
 * `DOCKER_HOST` for docker). Nothing else is inherited.
 */
export function minimalEnvironment(tool: string): Record<string, string> {
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
    HOME: process.env.HOME ?? '/tmp',
  };
  if (basename(tool) === 'git') {
    for (const [key, value] of Object.entries(process.env)) {
      if (key.startsWith('GIT_') && value !== undefined) env[key] = value;
    }
  }
  if (basename(tool) === 'docker' && process.env.DOCKER_HOST !== undefined) {
    env.DOCKER_HOST = process.env.DOCKER_HOST;
  }
  return env;
}

/** F8: a child error tail never carries an environment value. */
export function scrub(text: string): string {
  let out = text;
  for (const value of Object.values(process.env)) {
    if (typeof value !== 'string' || value.length < 4) continue;
    if (out.includes(value)) out = out.split(value).join('[redacted]');
  }
  return out;
}

const readPipe = async (stream: ReadableStream<Uint8Array> | null): Promise<string> =>
  stream === null ? '' : new Response(stream).text();

interface ActiveChild {
  kill(signal?: string | number): void;
  exited: Promise<number>;
}

let activeChild: ActiveChild | null = null;

/** Stop the one active child: TERM, a bounded wait, KILL, then reap. */
export async function cancelActiveChild(graceMs = 2000): Promise<void> {
  const child = activeChild;
  if (child === null) return;
  activeChild = null;
  try {
    child.kill('SIGTERM');
  } catch {
    // Already gone.
  }
  const exited = child.exited.then(
    () => 'exited' as const,
    () => 'exited' as const,
  );
  const timeout = new Promise<'timeout'>((resolveTimeout) => {
    setTimeout(() => resolveTimeout('timeout'), graceMs);
  });
  if ((await Promise.race([exited, timeout])) === 'timeout') {
    try {
      child.kill('SIGKILL');
    } catch {
      // Already gone.
    }
    await exited;
  }
}

export type CleanupTask = () => void | Promise<void>;

const cleanupTasks: CleanupTask[] = [];

/** Register an undo for this run; the returned function unregisters it after a normal undo. */
export function addCleanup(task: CleanupTask): () => void {
  cleanupTasks.push(task);
  return () => {
    const index = cleanupTasks.indexOf(task);
    if (index >= 0) cleanupTasks.splice(index, 1);
  };
}

/**
 * One cleanup path: cancel the active child, then run every registered undo
 * last-in-first-out. Every error is collected and surfaced as one message.
 */
export async function runCleanup(): Promise<void> {
  const errors: string[] = [];
  try {
    await cancelActiveChild();
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error));
  }
  while (cleanupTasks.length > 0) {
    const task = cleanupTasks.pop() as CleanupTask;
    try {
      await task();
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
    }
  }
  if (errors.length > 0) throw new Error(errors.join('; '));
}

export async function runCommand(argv: readonly string[], options: RunOptions = {}): Promise<RunResult> {
  let proc: {
    exited: Promise<number>;
    stdout: ReadableStream<Uint8Array> | null;
    stderr: ReadableStream<Uint8Array> | null;
    kill(signal?: string | number): void;
  };
  try {
    proc = Bun.spawn(argv, {
      cwd: options.cwd,
      env: options.env ?? minimalEnvironment(argv[0] ?? ''),
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
    });
  } catch (error) {
    throw new Error(`could not start ${argv[0]}: ${error instanceof Error ? error.message : String(error)}`);
  }
  activeChild = proc;
  try {
    const [stdout, stderr, code] = await Promise.all([
      readPipe(proc.stdout),
      readPipe(proc.stderr),
      proc.exited,
    ]);
    return { code, stdout, stderr };
  } finally {
    if (activeChild === proc) activeChild = null;
  }
}
