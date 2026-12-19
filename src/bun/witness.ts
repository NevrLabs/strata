/**
 * A3/F8: the build's version witness reader. The witness must be a real file
 * in a real directory: a linked `_strata` or `build-id` fails the boot rather
 * than being followed.
 */
import { lstatSync, readFileSync } from 'node:fs';
import type { Stats } from 'node:fs';
import { join } from 'node:path';

const isEnoent = (error: unknown): boolean => (error as { code?: unknown } | null)?.code === 'ENOENT';

export function loadWitness(clientDir: string): string | null {
  const dir = join(clientDir, '_strata');
  let dirInfo: Stats;
  try {
    dirInfo = lstatSync(dir);
  } catch (error) {
    if (isEnoent(error)) return null;
    throw error;
  }
  if (dirInfo.isSymbolicLink()) throw new Error(`strata-bun: refusing witness directory ${dir}: is a symlink`);
  if (!dirInfo.isDirectory()) throw new Error(`strata-bun: refusing witness directory ${dir}: is not a directory`);
  const path = join(dir, 'build-id');
  let info: Stats;
  try {
    info = lstatSync(path);
  } catch (error) {
    if (isEnoent(error)) return null;
    throw error;
  }
  if (info.isSymbolicLink()) throw new Error(`strata-bun: refusing witness ${path}: is a symlink`);
  if (!info.isFile()) throw new Error(`strata-bun: refusing witness ${path}: is not a regular file`);
  return readFileSync(path, 'utf8');
}
