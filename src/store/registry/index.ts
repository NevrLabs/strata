/**
 * R1 — the registry store's public surface (design v0.8 §4.1, L14). Every
 * exported store function takes an `Operator`; the binding itself is read
 * only by `db.ts`.
 */
export * from './audit';
export * from './builds';
export * from './db';
export * from './deploys';
export * from './operators';
export * from './projects';
export * from './secrets';
export * from './sites';
export * from './sources';
export * from './types';
