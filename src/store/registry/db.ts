/**
 * R1 — the one place the registry binding is read (design v0.8 L14, K1,
 * §11 R1). Every other registry module takes the binding returned here as a
 * parameter or calls this accessor; nothing outside src/store/registry/ reads
 * `env.REGISTRY`.
 */
import { env } from 'cloudflare:workers';

import { RegistryError } from './types';

export type RegistryDb = Pick<D1Database, 'prepare' | 'batch'>;

export function registryDb(): RegistryDb {
  const db = env.REGISTRY;
  if (!db) throw new RegistryError(500, 'the registry database binding REGISTRY is not configured');
  return db;
}
