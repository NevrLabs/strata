/**
 * B1/B2 (design v0.8 §11): the Bun store and server's own type surface. The
 * repository carries no `@types/bun`, so this file names what `src/store/bun-*.ts`,
 * `src/bun/` and `test/bun/` call on Bun — and, inside `tsconfig.bun.json` only,
 * makes the D1 and R2 names the unchanged store modules type with resolve to the
 * facade's shapes: on Bun the facade is the database those modules compile
 * against, which is what the parity harness then runs. The root tsconfig
 * excludes this file.
 */

declare module 'bun:sqlite' {
  /** The members `bun-db.ts` and `bun-migrate.ts` call; the module's own surface is larger. */
  export interface Statement {
    all(...params: unknown[]): unknown[];
    get(...params: unknown[]): unknown;
    run(...params: unknown[]): unknown;
    finalize(): void;
  }

  export class Database {
    constructor(location?: string);
    prepare(sql: string): Statement;
    run(sql: string, ...params: unknown[]): unknown;
    transaction<T>(fn: () => T): () => T;
    close(): void;
  }
}

/** The subset of Bun's runner the parity harness uses (`test/bun/db.test.ts`). */
declare module 'bun:test' {
  interface Matcher {
    not: Matcher;
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    toHaveLength(length: number): void;
    toMatchObject(expected: object): void;
    toBeNull(): void;
    toBeUndefined(): void;
    toBeInstanceOf(expected: abstract new (...args: never[]) => unknown): void;
    toContain(expected: unknown): void;
    toContainEqual(expected: unknown): void;
    toHaveProperty(path: string | readonly (string | number)[], value?: unknown): void;
    toMatch(pattern: RegExp | string): void;
    toThrow(expected?: unknown): void;
    toBeGreaterThan(expected: number): void;
    toBeGreaterThanOrEqual(expected: number): void;
    toBeLessThan(expected: number): void;
  }

  export function expect<T = unknown>(actual: T): Matcher;
  export function describe(name: string, fn: () => void): void;
  export const it: {
    (name: string, fn: () => unknown | Promise<unknown>): void;
    skipIf(condition: unknown): (name: string, fn: () => unknown | Promise<unknown>) => void;
  };
  export function afterEach(fn: () => unknown | Promise<unknown>): void;
  export const mock: { module(path: string, factory: () => unknown): unknown };
}

declare module 'cloudflare:workers' {
  /** On Bun the store reads the facade, never a Worker binding (`src/store/bun-env.ts`). */
  export const env: import('../store/bun-env').BunEnv;
}

// The D1 and R2 names the store modules type with are the facade's shapes
// here; the Worker's own declarations cover the root program. `D1Database` is
// the facade-only view (#66), never the owner handle.

// The Bun runtime globals `src/bun/entry.ts` and `cli/` call (no `@types/bun`).
declare const Bun: {
  readonly version: string;
  file(path: string): { readonly type: string };
  serve(options: {
    hostname?: string;
    port: number;
    fetch: (request: Request) => Response | Promise<Response>;
  }): {
    readonly port: number;
    stop(closeActiveConnections?: boolean): Promise<void>;
  };
  spawn(
    argv: readonly string[],
    options?: {
      cwd?: string;
      env?: Record<string, string | undefined>;
      stdin?: 'ignore' | 'pipe';
      stdout?: 'ignore' | 'pipe';
      stderr?: 'ignore' | 'pipe';
    },
  ): {
    readonly pid: number;
    exited: Promise<number>;
    stdout: ReadableStream<Uint8Array> | null;
    stderr: ReadableStream<Uint8Array> | null;
    kill(signal?: string | number): void;
    unref(): void;
  };
};

declare type D1Database = import('../store/bun-db').BunD1Database;
declare type D1PreparedStatement = import('../store/bun-db').BunPreparedStatement;
declare type D1Result<T = unknown> = import('../store/bun-db').BunResult<T>;
declare type R2ObjectBody = import('../store/bun-files').BunR2ObjectBody;

/** The subset of `App.Locals` the route modules read (`src/env.d.ts` declares the full one). */
declare namespace App {
  interface Locals {
    reader: import('../store/types').Reader;
    notFound?: boolean;
    refreshNow?: () => Promise<import('../store/types').Reader>;
  }
}
