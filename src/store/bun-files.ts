/**
 * Spike #46b-2: a read-only, directory-backed `R2Bucket` subset for the Bun
 * server (research #51 item 6). Keys are opaque: the path is the SHA-256 of
 * the exact UTF-8 key under the store's root, so no key text ever reaches the
 * filesystem. Absence is null; a non-regular file (or any other filesystem
 * error) is an operational error, not a miss.
 */
import { createHash } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { join, resolve } from 'node:path';

// Bun is a runtime global; this tree has no bun types in the spike.
declare const Bun: {
  file(path: string): {
    readonly size: number;
    readonly type: string;
    stream(): ReadableStream<Uint8Array>;
    text(): Promise<string>;
    arrayBuffer(): Promise<ArrayBuffer>;
  };
};

export interface BunR2ObjectBody {
  readonly size: number;
  readonly body: ReadableStream<Uint8Array>;
  readonly httpMetadata: Record<string, string>;
  text(): Promise<string>;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface BunFileStore {
  get(key: string): Promise<BunR2ObjectBody | null>;
  head(key: string): Promise<{ key: string; size: number } | null>;
}

const missing = (error: unknown): boolean => {
  const code = (error as { code?: unknown } | null)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR';
};

export function createFileStore(root: string): BunFileStore {
  const base = resolve(root);
  const lookup = (key: string): { path: string; size: number } | null => {
    if (typeof key !== 'string' || key.length === 0) throw new Error('bun-files: key must be a non-empty string');
    const path = join(base, createHash('sha256').update(key, 'utf8').digest('hex'));
    // A hex digest cannot escape `base`; the check stays because K10 is a control.
    if (path !== base && !path.startsWith(`${base}/`)) throw new Error('bun-files: key escaped the store');
    let info;
    try {
      info = lstatSync(path);
    } catch (error) {
      if (missing(error)) return null;
      throw error;
    }
    if (!info.isFile()) throw new Error(`bun-files: object ${key} is not a regular file`);
    return { path, size: info.size };
  };

  return {
    async get(key) {
      const found = lookup(key);
      if (!found) return null;
      const file = Bun.file(found.path);
      return {
        size: found.size,
        body: file.stream(),
        httpMetadata: {},
        text: () => file.text(),
        arrayBuffer: () => file.arrayBuffer(),
      };
    },
    async head(key) {
      const found = lookup(key);
      return found ? { key, size: found.size } : null;
    },
  };
}
