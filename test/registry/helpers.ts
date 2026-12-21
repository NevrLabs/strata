/**
 * R1 — shared helpers for the registry store tests. Tests call the store; the
 * raw binding is reached only for direct assertions (sqlite_master, the
 * ciphertext column, trigger refusals) through the store's own `registryDb()`.
 */
import { registryDb } from '../../src/store/registry/db';
import type { Operator } from '../../src/store/registry/types';

export const admin: Operator = {
  sub: 'operator-1',
  perms: ['site:create', 'site:admin', 'build:run'],
};

export const db = () => registryDb();

export async function failure(run: Promise<unknown>): Promise<Error> {
  try {
    await run;
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
  throw new Error('expected rejection');
}

export async function rows<T>(sql: string, ...args: unknown[]): Promise<T[]> {
  const statement = args.length > 0 ? db().prepare(sql).bind(...args) : db().prepare(sql);
  return (await statement.all<T>()).results;
}

export async function one<T>(sql: string, ...args: unknown[]): Promise<T | null> {
  const statement = args.length > 0 ? db().prepare(sql).bind(...args) : db().prepare(sql);
  return statement.first<T>();
}

export async function execute(sql: string, ...args: unknown[]): Promise<void> {
  const statement = args.length > 0 ? db().prepare(sql).bind(...args) : db().prepare(sql);
  await statement.run();
}
