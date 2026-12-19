/**
 * The CLI's one child-process shape (design v0.8 §7.1, §7.3 step 2): fixed
 * argv through `Bun.spawn`, no shell, explicit cwd and an explicit environment.
 */
import { resolve } from 'node:path';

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

const readPipe = async (stream: ReadableStream<Uint8Array> | null): Promise<string> =>
  stream === null ? '' : new Response(stream).text();

export async function runCommand(argv: readonly string[], options: RunOptions = {}): Promise<RunResult> {
  let proc: {
    exited: Promise<number>;
    stdout: ReadableStream<Uint8Array> | null;
    stderr: ReadableStream<Uint8Array> | null;
  };
  try {
    proc = Bun.spawn(argv, {
      cwd: options.cwd,
      env: options.env,
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
    });
  } catch (error) {
    throw new Error(`could not start ${argv[0]}: ${error instanceof Error ? error.message : String(error)}`);
  }
  const [stdout, stderr, code] = await Promise.all([
    readPipe(proc.stdout),
    readPipe(proc.stderr),
    proc.exited,
  ]);
  return { code, stdout, stderr };
}
