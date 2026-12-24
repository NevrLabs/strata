/**
 * R1 — the registry store's public surface (design v0.8 §4.1, L14). Every
 * exported store function takes an `Operator`; the binding itself is read
 * only by `db.ts`, and the raw database and audit builders stay module-internal
 * (F14: the barrel exports neither).
 */
export * from './builds';
export * from './cli-codes';
export * from './deploys';
export * from './operators';
export * from './projects';
export * from './secrets';
export * from './site-events';
export * from './sites';
export * from './sources';
export * from './types';
