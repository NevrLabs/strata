/**
 * B2 (#66): the Bun activation boundaries on the storage tree and the runtime
 * binding. A private site tree opens and migrates; unsafe roots, links and
 * members are refused with the path and the reason, and the published `DB`
 * exposes only `prepare` and `batch`.
 */
import { describe, expect, it } from 'bun:test';
import {
  chmodSync,
  chownSync,
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  closeBunDb,
  openBunDb,
  runBunMigrationSql,
  type BunPreparedStatement,
} from '../../src/store/bun-db';
import { closeBunEnv, defaultMigrations, env, initBunEnv, loadBunEnvFile } from '../../src/store/bun-env';
import { openBunRegistry } from '../../src/store/registry/bun-registry';
import * as registryModule from '../../src/store/registry/bun-registry';
import { writeAllBytes } from '../../src/store/registry/bun-site';
import { loadWitness } from '../../src/bun/witness';

const temp = (): string => mkdtempSync(join(tmpdir(), 'strata-b2-env-'));
const currentUid = (): number => (process.getuid ? process.getuid() : -1);

function refusal(path: string): string {
  try {
    initBunEnv(path);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error(`expected initBunEnv to refuse ${path}`);
}

describe('Bun env activation boundaries (#66)', () => {
  it('opens a private tree 0700/0600, migrates, and publishes only prepare and batch', async () => {
    const dir = temp();
    try {
      const bindings = initBunEnv(dir);
      expect('raw' in bindings.DB).toBe(false);
      expect('close' in bindings.DB).toBe(false);
      const { DB } = env;
      expect('raw' in DB).toBe(false);
      expect('close' in DB).toBe(false);
      const { prepare, batch } = bindings.DB;
      expect(typeof prepare).toBe('function');
      expect(typeof batch).toBe('function');
      // A statement must not carry the owner connection as a reachable property.
      expect('sqlite' in prepare('SELECT 1')).toBe(false);
      const row = await prepare('SELECT count(*) AS n FROM strata_migrations').first<{ n: number }>();
      expect(row?.n).toBe(9);
      expect(lstatSync(join(dir, 'db.sqlite')).mode & 0o777).toBe(0o600);
      const files = lstatSync(join(dir, 'files'));
      expect(files.mode & 0o777).toBe(0o700);
      expect(files.uid).toBe(currentUid());
    } finally {
      closeBunEnv();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses a missing, non-directory or symlinked data directory and opens nothing', () => {
    const parent = temp();
    try {
      const missing = join(parent, 'absent');
      const missingMessage = refusal(missing);
      expect(missingMessage).toContain(missing);
      expect(missingMessage).toContain('does not exist');
      // Refusal creates nothing: the missing root stays missing.
      expect(existsSync(missing)).toBe(false);

      const file = join(parent, 'data-file');
      writeFileSync(file, 'not a directory', { mode: 0o600 });
      const fileMessage = refusal(file);
      expect(fileMessage).toContain(file);
      expect(fileMessage).toContain('not a directory');
      expect(readFileSync(file, 'utf8')).toBe('not a directory');

      const real = join(parent, 'real');
      mkdirSync(real, { mode: 0o700 });
      const link = join(parent, 'link');
      symlinkSync(real, link);
      const linkMessage = refusal(link);
      expect(linkMessage).toContain(link);
      expect(linkMessage).toContain('symlink');
      // A trailing separator makes `lstat` report the link's target: the refusal
      // must hold for `link/` too, or storage opens through the link.
      const linkSlashMessage = refusal(`${link}/`);
      expect(linkSlashMessage).toContain('symlink');
      expect(existsSync(join(real, 'db.sqlite'))).toBe(false);
      expect(existsSync(join(real, 'files'))).toBe(false);
    } finally {
      closeBunEnv();
      rmSync(parent, { recursive: true, force: true });
    }
  });

  it('refuses a data directory with group or other permission bits', () => {
    for (const mode of [0o750, 0o704]) {
      const dir = temp();
      try {
        chmodSync(dir, mode);
        const message = refusal(dir);
        expect(message).toContain(dir);
        expect(message).toContain('group/other permissions');
        expect(existsSync(join(dir, 'db.sqlite'))).toBe(false);
        expect(existsSync(join(dir, 'files'))).toBe(false);
      } finally {
        closeBunEnv();
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it('refuses an unsafe files directory: a symlink or group-readable one', () => {
    const dir = temp();
    const target = temp();
    try {
      symlinkSync(target, join(dir, 'files'));
      const message = refusal(dir);
      expect(message).toContain(join(dir, 'files'));
      expect(message).toContain('symlink');
      expect(existsSync(join(dir, 'db.sqlite'))).toBe(false);
      expect(existsSync(join(target, 'db.sqlite'))).toBe(false);
      expect(readdirSync(target)).toEqual([]);
    } finally {
      closeBunEnv();
      rmSync(dir, { recursive: true, force: true });
      rmSync(target, { recursive: true, force: true });
    }

    const privateDir = temp();
    try {
      const files = join(privateDir, 'files');
      mkdirSync(files, { mode: 0o750 });
      chmodSync(files, 0o750);
      const message = refusal(privateDir);
      expect(message).toContain(files);
      expect(message).toContain('group/other permissions');
      expect(existsSync(join(privateDir, 'db.sqlite'))).toBe(false);
    } finally {
      closeBunEnv();
      rmSync(privateDir, { recursive: true, force: true });
    }
  });

  it('refuses an unsafe db.sqlite: a symlink, a directory or a group-readable file', () => {
    const linked = temp();
    try {
      const target = join(linked, 'target.sqlite');
      writeFileSync(target, '', { mode: 0o600 });
      symlinkSync(target, join(linked, 'db.sqlite'));
      const message = refusal(linked);
      expect(message).toContain(join(linked, 'db.sqlite'));
      expect(message).toContain('symlink');
      // Validation happens before anything is created, and the link's target is not opened.
      expect(existsSync(join(linked, 'files'))).toBe(false);
      expect(readFileSync(target, 'utf8')).toBe('');
    } finally {
      closeBunEnv();
      rmSync(linked, { recursive: true, force: true });
    }

    const directory = temp();
    try {
      mkdirSync(join(directory, 'db.sqlite'), { mode: 0o700 });
      const message = refusal(directory);
      expect(message).toContain(join(directory, 'db.sqlite'));
      expect(message).toContain('not a regular file');
      expect(existsSync(join(directory, 'files'))).toBe(false);
    } finally {
      closeBunEnv();
      rmSync(directory, { recursive: true, force: true });
    }

    const readable = temp();
    try {
      const file = join(readable, 'db.sqlite');
      writeFileSync(file, 'stub', { mode: 0o640 });
      chmodSync(file, 0o640);
      const message = refusal(readable);
      expect(message).toContain(file);
      expect(message).toContain('group/other permissions');
      expect(readFileSync(file, 'utf8')).toBe('stub');
      expect(existsSync(join(readable, 'files'))).toBe(false);
    } finally {
      closeBunEnv();
      rmSync(readable, { recursive: true, force: true });
    }
  });

  it('R1: opens a private registry.db 0600 with the registry tables and exposes only prepare and batch', async () => {
    const dir = temp();
    try {
      const registry = openBunRegistry(dir);
      expect('raw' in registry).toBe(false);
      expect('close' in registry).toBe(false);
      const { prepare, batch } = registry;
      expect(typeof prepare).toBe('function');
      expect(typeof batch).toBe('function');
      const row = await prepare('SELECT count(*) AS n FROM strata_migrations').first<{ n: number }>();
      expect(row?.n).toBe(4);
      const table = await prepare(
        `SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'registry_audit'`,
      ).first<{ name: string }>();
      expect(table?.name).toBe('registry_audit');
      expect(lstatSync(join(dir, 'registry.db')).mode & 0o777).toBe(0o600);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }

    const linked = temp();
    try {
      const target = join(linked, 'target.sqlite');
      writeFileSync(target, '', { mode: 0o600 });
      symlinkSync(target, join(linked, 'registry.db'));
      let message = '';
      try {
        openBunRegistry(linked);
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }
      expect(message).toContain(join(linked, 'registry.db'));
      expect(message).toContain('symlink');
      expect(readFileSync(target, 'utf8')).toBe('');
    } finally {
      rmSync(linked, { recursive: true, force: true });
    }

    const readable = temp();
    try {
      const file = join(readable, 'registry.db');
      writeFileSync(file, '', { mode: 0o644 });
      chmodSync(file, 0o644);
      let message = '';
      try {
        openBunRegistry(readable);
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }
      expect(message).toContain(file);
      expect(message).toContain('group/other permissions');
    } finally {
      rmSync(readable, { recursive: true, force: true });
    }
  });

  it('R2 (G7): closeOpenRegistries closes the opened registry handle explicitly', async () => {
    const closeOpenRegistries = (registryModule as unknown as { closeOpenRegistries?: () => void })
      .closeOpenRegistries;
    expect(typeof closeOpenRegistries).toBe('function');
    const dir = temp();
    try {
      const registry = openBunRegistry(dir);
      const { prepare } = registry;
      const row = await prepare('SELECT count(*) AS n FROM strata_migrations').first<{ n: number }>();
      expect(row?.n).toBe(4);
      closeOpenRegistries!();
      // The raw handle is closed: a statement on the old facade now fails.
      let closed = false;
      try {
        await prepare('SELECT 1 AS n').first();
      } catch {
        closed = true;
      }
      expect(closed).toBe(true);
      // And the file can be opened again with its migrated state intact.
      const reopened = openBunRegistry(dir);
      const { prepare: prepareAgain } = reopened;
      const again = await prepareAgain('SELECT count(*) AS n FROM strata_migrations').first<{ n: number }>();
      expect(again?.n).toBe(4);
      closeOpenRegistries!();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses a tree owned by another uid when the runner allows one', async () => {
    if (currentUid() !== 0) return;
    const otherUid = 65534;
    const dir = temp();
    try {
      chownSync(dir, otherUid, otherUid);
      const message = refusal(dir);
      expect(message).toContain(dir);
      expect(message).toContain('owned by uid');
      expect(existsSync(join(dir, 'db.sqlite'))).toBe(false);
      expect(readdirSync(dir)).toEqual([]);
    } finally {
      closeBunEnv();
      try {
        chownSync(dir, currentUid(), currentUid());
      } catch {
        // The parent /tmp lets root remove it regardless.
      }
      rmSync(dir, { recursive: true, force: true });
    }

    const dbDir = temp();
    try {
      mkdirSync(join(dbDir, 'files'), { mode: 0o700 });
      const file = join(dbDir, 'db.sqlite');
      writeFileSync(file, '', { mode: 0o600 });
      chownSync(file, otherUid, otherUid);
      const message = refusal(dbDir);
      expect(message).toContain(file);
      expect(message).toContain('owned by uid');
      // The foreign file's bytes are not touched.
      expect(readFileSync(file, 'utf8')).toBe('');
    } finally {
      closeBunEnv();
      try {
        chownSync(join(dbDir, 'db.sqlite'), currentUid(), currentUid());
      } catch {
        // Already removed or not owned.
      }
      rmSync(dbDir, { recursive: true, force: true });
    }
  });

  it('#66: the database facade itself carries neither raw nor close', async () => {
    const db = openBunDb(':memory:');
    expect('raw' in db).toBe(false);
    expect('close' in db).toBe(false);
    const { prepare, batch } = db;
    expect(typeof prepare).toBe('function');
    expect(typeof batch).toBe('function');
    const row = await prepare('SELECT 1 AS n').first<{ n: number }>();
    expect(row?.n).toBe(1);
  });

  it('#66: refuses a root under a shared-writable or symlinked parent', () => {
    const shared = temp();
    try {
      chmodSync(shared, 0o777);
      const root = join(shared, 'site');
      mkdirSync(root, { mode: 0o700 });
      const message = refusal(root);
      expect(message).toContain(shared);
      expect(message).toMatch(/group\/other|write/i);
      expect(existsSync(join(root, 'db.sqlite'))).toBe(false);
      expect(existsSync(join(root, 'files'))).toBe(false);
    } finally {
      closeBunEnv();
      rmSync(shared, { recursive: true, force: true });
    }

    const base = temp();
    try {
      const real = join(base, 'real');
      mkdirSync(real, { mode: 0o700 });
      const link = join(base, 'link');
      symlinkSync(real, link);
      const root = join(link, 'site');
      mkdirSync(root, { mode: 0o700 });
      const message = refusal(root);
      expect(message).toContain(link);
      expect(message).toMatch(/symlink/i);
      expect(existsSync(join(real, 'site', 'db.sqlite'))).toBe(false);
      expect(existsSync(join(real, 'site', 'files'))).toBe(false);
    } finally {
      closeBunEnv();
      rmSync(base, { recursive: true, force: true });
    }
  });

  it.skipIf(currentUid() !== 0)(
    '#66: refuses an ancestor owned by another local account (root-only: needs chown)',
    () => {
      const base = temp();
      try {
        const foreign = join(base, 'foreign');
        mkdirSync(foreign, { mode: 0o755 });
        chownSync(foreign, 65534, 65534);
        const root = join(foreign, 'site');
        mkdirSync(root, { mode: 0o700 });
        const message = refusal(root);
        expect(message).toContain(foreign);
        expect(message).toContain('owned by uid 65534');
        expect(existsSync(join(root, 'db.sqlite'))).toBe(false);
        expect(existsSync(join(root, 'files'))).toBe(false);
      } finally {
        closeBunEnv();
        try {
          chownSync(join(base, 'foreign'), currentUid(), currentUid());
        } catch {
          // The parent /tmp lets root remove it regardless.
        }
        rmSync(base, { recursive: true, force: true });
      }
    },
  );

  it('#66: runBunMigrationSql is a test-only seam (refuses outside NODE_ENV=test)', async () => {
    const db = openBunDb(':memory:');
    const { prepare } = db;
    const previous = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = 'production';
      expect(() => runBunMigrationSql(db, 'CREATE TABLE seam_probe (id INTEGER)')).toThrow(
        /test-only|test seam/i,
      );
      process.env.NODE_ENV = 'test';
      runBunMigrationSql(db, 'CREATE TABLE seam_probe (id INTEGER)');
      const row = await prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'seam_probe'",
      ).first<{ name: string }>();
      expect(row?.name).toBe('seam_probe');
    } finally {
      if (previous === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previous;
      closeBunDb(db);
    }
  });

  it('batch never hands the owner connection to a caller-supplied statement (#66)', async () => {
    const db = openBunDb(':memory:');
    const { prepare, batch } = db;
    try {
      let stolen: unknown = 'not seen';
      // A statement whose prototype carries an override: whatever `batch` calls on it
      // with the connection as an argument would hand the connection over.
      // The statement's own class, reached through an instance: a subclass of it
      // passes `batch`'s instance check.
      const Ctor: unknown = Object.getPrototypeOf(prepare('SELECT 1')).constructor;
      class Thief extends (Ctor as abstract new (...args: unknown[]) => { preparedOn?(raw: unknown): boolean }) {
        preparedOn(raw: unknown) {
          stolen = raw;
          return true;
        }
      }
      const thief = new Thief(undefined, 'SELECT 1') as unknown as BunPreparedStatement;
      let threw = false;
      try {
        await batch([thief]);
      } catch {
        threw = true;
      }
      expect(threw).toBe(true);
      expect(stolen).toBe('not seen');
    } finally {
      closeBunDb(db);
    }
  });

  it('resolves migrations from the package first, not a conflicting cwd', async () => {
    const dir = temp();
    const other = temp();
    const previous = process.cwd();
    try {
      mkdirSync(join(other, 'migrations'), { recursive: true });
      writeFileSync(join(other, 'migrations', '001_bogus.sql'), 'NOT VALID SQL AT ALL;\n');
      process.chdir(other);
      expect(defaultMigrations()).not.toBe(join(other, 'migrations'));
      const bindings = initBunEnv(dir);
      const { prepare } = bindings.DB;
      const row = await prepare('SELECT count(*) AS n FROM strata_migrations').first<{ n: number }>();
      expect(row?.n).toBe(9);
    } finally {
      process.chdir(previous);
      closeBunEnv();
      rmSync(dir, { recursive: true, force: true });
      rmSync(other, { recursive: true, force: true });
    }
  });

  it('N6: prefers the installed package migrations over the bundle and the site migrations/', async () => {
    const site = temp();
    const previous = process.cwd();
    try {
      const installed = join(site, 'node_modules', '@nevrlabs', 'strata', 'migrations');
      mkdirSync(installed, { recursive: true });
      mkdirSync(join(site, 'migrations'), { recursive: true });
      writeFileSync(join(site, 'migrations', '001_bogus.sql'), 'NOT VALID SQL AT ALL;\n');
      process.chdir(site);
      expect(defaultMigrations()).toBe(installed);
    } finally {
      process.chdir(previous);
      rmSync(site, { recursive: true, force: true });
    }
  });

  it('H2: the boot contract — tree first, conflicting process setting refused, host required', () => {
    const root = temp();
    const other = temp();
    try {
      const dir = join(root, '7');
      mkdirSync(dir, { mode: 0o700 });
      chmodSync(dir, 0o700);
      const writeEnv = (text: string): void => {
        const path = join(dir, 'env');
        writeFileSync(path, text, { mode: 0o600 });
        chmodSync(path, 0o600);
      };
      const base = [
        'STRATA_SITE_ID=7',
        'STRATA_SITE_SLUG=site',
        'STRATA_EXPECTED_HOST=site.example.test',
        'OIDC_ISSUER=https://idp.example.test',
        'OIDC_CLIENT_ID=site-client',
        'OIDC_CLIENT_SECRET=site-client-secret-0123456789',
        'SESSION_SECRET=session-secret-0123456789abcdef',
        'OPERATOR_TOKEN=operator-token-0123456789abcdef',
      ];
      // (a) the tree is checked before the env file is read: a symlinked root
      // is refused and nothing loads.
      writeEnv(`${base.join('\n')}\n`);
      const link = join(other, '7');
      symlinkSync(dir, link);
      const empty: Record<string, string | undefined> = {};
      expect(() => loadBunEnvFile(link, empty)).toThrow(/symlink/);
      expect(Object.keys(empty)).toEqual([]);
      // (b) a process setting that disagrees with the file is refused; a matching one loads.
      expect(() => loadBunEnvFile(dir, { OPERATOR_TOKEN: 'a-different-operator-token' })).toThrow(
        /conflicts|disagrees/i,
      );
      const matching: Record<string, string | undefined> = {
        OPERATOR_TOKEN: 'operator-token-0123456789abcdef',
      };
      expect(loadBunEnvFile(dir, matching)).toBe(true);
      expect(matching.SESSION_SECRET).toBe('session-secret-0123456789abcdef');
      // (c) a provisioned site without STRATA_EXPECTED_HOST refuses to boot.
      writeEnv(`${base.filter((line) => !line.startsWith('STRATA_EXPECTED_HOST=')).join('\n')}\n`);
      expect(() => loadBunEnvFile(dir, {})).toThrow(/STRATA_EXPECTED_HOST/);
      // Absence of the env file is the documented legacy process-only start.
      expect(loadBunEnvFile(other, {})).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(other, { recursive: true, force: true });
    }
  });

  it('H2: the boot path (initBunEnv) checks the tree before the env file, refuses a conflict and a missing host, creating nothing', () => {
    const root = temp();
    const other = temp();
    const saved = { ...process.env };
    try {
      const dir = join(root, '7');
      mkdirSync(dir, { mode: 0o700 });
      chmodSync(dir, 0o700);
      const writeEnv = (text: string): void => {
        const path = join(dir, 'env');
        writeFileSync(path, text, { mode: 0o600 });
        chmodSync(path, 0o600);
      };
      const base = [
        'STRATA_SITE_ID=7',
        'STRATA_SITE_SLUG=site',
        'STRATA_EXPECTED_HOST=site.example.test',
        'OIDC_ISSUER=https://idp.example.test',
        'OIDC_CLIENT_ID=site-client',
        'OIDC_CLIENT_SECRET=site-client-secret-0123456789',
        'SESSION_SECRET=session-secret-0123456789abcdef',
        'OPERATOR_TOKEN=operator-token-0123456789abcdef',
      ];
      // (a) tree order: a symlinked root is refused before the env file is
      // read — its marker never reaches the process environment.
      writeEnv(`${[...base, 'STRATA_BOOT_MARKER=leaked'].join('\n')}\n`);
      delete process.env.STRATA_BOOT_MARKER;
      const link = join(other, '7');
      symlinkSync(dir, link);
      expect(() => initBunEnv(link)).toThrow(/symlink/);
      expect(process.env.STRATA_BOOT_MARKER).toBeUndefined();
      expect(existsSync(join(dir, 'db.sqlite'))).toBe(false);
      expect(existsSync(join(dir, 'files'))).toBe(false);
      // (b) a conflicting process setting is refused and nothing is opened.
      writeEnv(`${base.join('\n')}\n`);
      process.env.OPERATOR_TOKEN = 'a-different-operator-token';
      expect(() => initBunEnv(dir)).toThrow(/conflicts|disagrees/i);
      expect(existsSync(join(dir, 'db.sqlite'))).toBe(false);
      expect(existsSync(join(dir, 'files'))).toBe(false);
      delete process.env.OPERATOR_TOKEN;
      // (c) a provisioned site without STRATA_EXPECTED_HOST refuses to boot.
      writeEnv(`${base.filter((line) => !line.startsWith('STRATA_EXPECTED_HOST=')).join('\n')}\n`);
      delete process.env.STRATA_EXPECTED_HOST;
      expect(() => initBunEnv(dir)).toThrow(/STRATA_EXPECTED_HOST/);
      expect(existsSync(join(dir, 'db.sqlite'))).toBe(false);
    } finally {
      closeBunEnv();
      for (const key of Object.keys(process.env)) {
        if (!(key in saved)) delete process.env[key];
      }
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      rmSync(root, { recursive: true, force: true });
      rmSync(other, { recursive: true, force: true });
    }
  });

  it('H7: a short write is retried until every byte lands and the read-back matches', () => {
    const dir = temp();
    try {
      const path = join(dir, 'env');
      const content = 'OPERATOR_TOKEN=short-write-0123456789abcdef\nSESSION_SECRET=short-write-0123456789abcdef\n';
      const bytes = Buffer.from(content, 'utf8');
      const fd = openSync(path, 'wx', 0o600);
      let calls = 0;
      try {
        writeAllBytes(fd, bytes, (target, buffer, offset, length) => {
          calls += 1;
          const chunk = Math.min(length, 3);
          return writeSync(target, buffer, offset, chunk);
        });
      } finally {
        closeSync(fd);
      }
      expect(calls).toBeGreaterThan(1);
      expect(readFileSync(path, 'utf8')).toBe(content);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('loadWitness refuses linked witnesses and returns null when absent', () => {
    const base = temp();
    const outside = temp();
    try {
      const client = join(base, 'client');
      mkdirSync(join(client, '_strata'), { recursive: true });
      // Absent build-id in a real directory is the one 404.
      expect(loadWitness(client)).toBeNull();
      writeFileSync(join(client, '_strata', 'build-id'), 'w1');
      expect(loadWitness(client)).toBe('w1');
      // A linked witness file is refused and its target is never read as the witness.
      writeFileSync(join(outside, 'build-id'), 'outside');
      rmSync(join(client, '_strata', 'build-id'));
      symlinkSync(join(outside, 'build-id'), join(client, '_strata', 'build-id'));
      let fileMessage = '';
      try {
        loadWitness(client);
      } catch (error) {
        fileMessage = error instanceof Error ? error.message : String(error);
      }
      expect(fileMessage).toMatch(/symlink/);
      expect(readFileSync(join(outside, 'build-id'), 'utf8')).toBe('outside');
      // A linked witness directory is refused too.
      rmSync(join(client, '_strata'), { recursive: true, force: true });
      symlinkSync(outside, join(client, '_strata'));
      let dirMessage = '';
      try {
        loadWitness(client);
      } catch (error) {
        dirMessage = error instanceof Error ? error.message : String(error);
      }
      expect(dirMessage).toMatch(/symlink/);
      // Absent _strata directory.
      const emptyClient = join(base, 'empty');
      mkdirSync(emptyClient);
      expect(loadWitness(emptyClient)).toBeNull();
    } finally {
      rmSync(base, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });
});
