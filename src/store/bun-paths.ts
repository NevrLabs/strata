/**
 * The Bun store's private-tree checks (#66, design v0.8 §2.1, §3.2). One
 * implementation for the site's tree, the registry's and provisioning's, split
 * from `bun-db.ts` so the env-file boot contract can be tested without the
 * `bun:sqlite` import.
 *
 * The checks are by path: the ancestors must be owned by the service account
 * or root — a parent another account owns could rename the tree after these
 * checks (a sticky world-writable parent such as /tmp is allowed only because
 * it is root-owned; the owner of a sticky directory can still rename its own
 * entries). The mode rule is "no group/other bits" (0o077 clear), not one
 * exact mode.
 */
import { closeSync, lstatSync, openSync } from 'node:fs';
import type { Stats } from 'node:fs';
import { resolve, sep } from 'node:path';

const runningUid = (): number => (process.getuid ? process.getuid() : -1);

/**
 * #66: the owners an ancestor of a private tree may have — root (0) owns the
 * system's shared parents (/tmp, /var/lib, /) and the service account owns its
 * own tree. Any other owner can rename a component after validation. The
 * sticky exception in `ensurePrivateAncestors` applies to root's directories
 * only: the owner of a sticky directory can rename its own entries.
 */
const TRUSTED_ANCESTOR_UIDS: readonly number[] = [0, runningUid()];
const ENOENT = (error: unknown): boolean => (error as { code?: unknown } | null)?.code === 'ENOENT';

export function inspectPath(path: string): Stats | null {
  try {
    return lstatSync(path);
  } catch (error) {
    if (ENOENT(error)) return null;
    throw error;
  }
}

const modeOf = (info: Stats): string => `0${(info.mode & 0o777).toString(8).padStart(3, '0')}`;

function ensurePrivateAncestors(path: string, label: string): void {
  const resolved = resolve(path);
  const parts = resolved.split(sep).filter(Boolean);
  let current = resolved.startsWith(sep) ? sep : '';
  for (let index = 0; index < parts.length - 1; index += 1) {
    current = current === sep || current === '' ? `${current}${parts[index]}` : `${current}${sep}${parts[index]}`;
    const info = inspectPath(current);
    if (!info) continue;
    if (info.isSymbolicLink()) {
      throw new Error(`bun-env: refusing ${label} ${path}: parent ${current} is a symlink`);
    }
    if (!info.isDirectory()) {
      throw new Error(`bun-env: refusing ${label} ${path}: parent ${current} is not a directory`);
    }
    // #66: the owner check comes before the sticky exception, so it holds for
    // sticky parents too (a sticky directory owned by another account can be
    // renamed by its owner).
    if (!TRUSTED_ANCESTOR_UIDS.includes(info.uid)) {
      throw new Error(
        `bun-env: refusing ${label} ${path}: parent ${current} is owned by uid ${info.uid}, not the service uid (${runningUid()}) or root`,
      );
    }
    if ((info.mode & 0o022) !== 0 && (info.mode & 0o1000) === 0) {
      throw new Error(
        `bun-env: refusing ${label} ${path}: parent ${current} has group/other write permissions (${modeOf(info)})`,
      );
    }
  }
}

/**
 * F14/#66: a directory must exist, not be a symlink, be ours with no
 * group/other bits, and sit under no symlinked or shared-writable parent (a
 * parent another account can swap the tree through). One implementation for
 * the site's tree and the registry's.
 */
export function ensurePrivateDirectory(path: string, label: string): void {
  const info = inspectPath(path);
  if (!info) throw new Error(`bun-env: refusing ${label} ${path}: does not exist`);
  if (info.isSymbolicLink()) throw new Error(`bun-env: refusing ${label} ${path}: is a symlink`);
  if (!info.isDirectory()) throw new Error(`bun-env: refusing ${label} ${path}: is not a directory`);
  if (info.uid !== runningUid()) {
    throw new Error(`bun-env: refusing ${label} ${path}: is owned by uid ${info.uid}, not ${runningUid()}`);
  }
  if ((info.mode & 0o077) !== 0) {
    throw new Error(`bun-env: refusing ${label} ${path}: has group/other permissions (${modeOf(info)})`);
  }
  ensurePrivateAncestors(path, label);
}

/**
 * F14/#66: the three private-file checks — a real regular file, not a symlink,
 * ours with no group/other bits — and creation at 0o600 when absent. One
 * implementation for `initBunEnv` and the registry's Bun opener.
 */
export function ensurePrivateDatabaseFile(path: string, label: string): void {
  const existing = inspectPath(path);
  if (!existing) {
    const fd = openSync(path, 'wx', 0o600);
    closeSync(fd);
  }
  const info = existing ?? lstatSync(path);
  if (info.isSymbolicLink()) throw new Error(`bun-env: refusing ${label} ${path}: is a symlink`);
  if (!info.isFile()) throw new Error(`bun-env: refusing ${label} ${path}: is not a regular file`);
  if (info.uid !== runningUid()) {
    throw new Error(`bun-env: refusing ${label} ${path}: is owned by uid ${info.uid}, not ${runningUid()}`);
  }
  if ((info.mode & 0o077) !== 0) {
    throw new Error(`bun-env: refusing ${label} ${path}: has group/other permissions (${modeOf(info)})`);
  }
}
