/**
 * R3 — the Bun column of §3.2's provisioning procedure (design v0.8 §3.2,
 * L13; #66). Every path lives under `<data>/sites/<id>/`: `db.sqlite` (0600,
 * migrated here and again idempotently on the site server's first boot),
 * `files/` (0700), `env` (0600), the systemd unit text and the reverse-proxy
 * route text. Nothing is installed or started here; CI emits and inspects the
 * text only.
 */
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeSync,
} from 'node:fs';
import { join, resolve } from 'node:path';

import {
  closeBunDb,
  ensurePrivateDatabaseFile,
  ensurePrivateDirectory,
  migrateBunDb,
  openBunDb,
} from '../bun-db';
import { defaultMigrations } from '../bun-env';
import type { RestrictedMode } from './types';

/** R3 (H1): the port's directory creation is exclusive — an existing tree is refused, never reused. */
export interface CreateSiteDatabaseOptions {
  migrationsDir?: string;
  restrictedMode?: RestrictedMode;
}

export interface BunSitePort {
  createDirectory(dataRoot: string, siteId: number): Promise<{ dir: string }>;
  createDatabase(
    dataRoot: string,
    siteId: number,
    options?: CreateSiteDatabaseOptions,
  ): Promise<{ path: string; dir: string }>;
  createFiles(dataRoot: string, siteId: number): Promise<{ path: string }>;
  writeEnv(dataRoot: string, siteId: number, content: string): Promise<{ path: string }>;
  writeUnit(dataRoot: string, siteId: number, content: string): Promise<{ path: string }>;
  writeRoute(dataRoot: string, siteId: number, content: string): Promise<{ path: string }>;
  discard(dataRoot: string, siteId: number): Promise<void>;
}

function sitePaths(dataRoot: string, siteId: number): { root: string; sites: string; dir: string } {
  if (!Number.isInteger(siteId) || siteId <= 0) throw new Error(`bun-site: refusing site id ${String(siteId)}`);
  const root = resolve(dataRoot);
  ensurePrivateDirectory(root, 'data directory');
  const sites = join(root, 'sites');
  const dir = join(sites, String(siteId));
  return { root, sites, dir };
}

function ensureSitesDir(sites: string): void {
  if (!existsSync(sites)) mkdirSync(sites, { mode: 0o700 });
  ensurePrivateDirectory(sites, 'sites directory');
}

function ensureSiteDir(dataRoot: string, siteId: number): string {
  const { sites, dir } = sitePaths(dataRoot, siteId);
  ensureSitesDir(sites);
  ensurePrivateDirectory(dir, 'site directory');
  return dir;
}

function writePrivateFile(path: string, content: string, label: string): void {
  const fd = openSync(path, 'wx', 0o600);
  try {
    const bytes = Buffer.from(content, 'utf8');
    let written = 0;
    while (written < bytes.length) written += writeSync(fd, bytes, written, bytes.length - written);
  } finally {
    closeSync(fd);
  }
  const info = lstatSync(path);
  if (info.isSymbolicLink() || !info.isFile()) throw new Error(`bun-site: ${label} ${path} is not a regular file`);
  if ((info.mode & 0o777) !== 0o600) {
    throw new Error(`bun-site: ${label} ${path} is not mode 0600`);
  }
  // H7: a short write is a failed step — read the bytes back and compare.
  if (readFileSync(path, 'utf8') !== content) {
    throw new Error(`bun-site: ${label} ${path} was not written completely`);
  }
}

export const bunSitePort: BunSitePort = {
  async createDirectory(dataRoot, siteId) {
    const { sites, dir } = sitePaths(dataRoot, siteId);
    ensureSitesDir(sites);
    // H1: exclusive — no `recursive`, and an existing tree is refused, never reused.
    mkdirSync(dir, { mode: 0o700 });
    ensurePrivateDirectory(dir, 'site directory');
    return { dir };
  },

  async createDatabase(dataRoot, siteId, options?: CreateSiteDatabaseOptions) {
    const dir = ensureSiteDir(dataRoot, siteId);
    const dbPath = join(dir, 'db.sqlite');
    ensurePrivateDatabaseFile(dbPath, 'site database file');
    const db = openBunDb(dbPath);
    try {
      migrateBunDb(db, options?.migrationsDir ?? defaultMigrations());
      // H11: the local `site` row carries the mode the registry recorded.
      await db
        .prepare(`UPDATE site SET restricted_mode = ? WHERE id = 1`)
        .bind(options?.restrictedMode ?? 'hidden')
        .run();
    } finally {
      closeBunDb(db);
    }
    return { path: dbPath, dir };
  },

  async createFiles(dataRoot, siteId) {
    const dir = ensureSiteDir(dataRoot, siteId);
    const files = join(dir, 'files');
    if (existsSync(files)) throw new Error(`bun-site: refusing existing files directory ${files}`);
    mkdirSync(files, { mode: 0o700 });
    ensurePrivateDirectory(files, 'files directory');
    return { path: files };
  },

  async writeEnv(dataRoot, siteId, content) {
    const dir = ensureSiteDir(dataRoot, siteId);
    const path = join(dir, 'env');
    writePrivateFile(path, content, 'env file');
    return { path };
  },

  async writeUnit(dataRoot, siteId, content) {
    const dir = ensureSiteDir(dataRoot, siteId);
    const path = join(dir, 'strata-site.service');
    writePrivateFile(path, content, 'systemd unit');
    return { path };
  },

  async writeRoute(dataRoot, siteId, content) {
    const dir = ensureSiteDir(dataRoot, siteId);
    const path = join(dir, 'route.conf');
    writePrivateFile(path, content, 'reverse-proxy route');
    return { path };
  },

  async discard(dataRoot, siteId) {
    if (!Number.isInteger(siteId) || siteId <= 0) return;
    const { dir } = sitePaths(dataRoot, siteId);
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  },
};
