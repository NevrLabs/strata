import { env } from 'cloudflare:workers';

import { TOP_LEVEL } from '../levels';

/**
 * G1: the stored ladder may not be longer than this install's. Labels and the
 * whole list may be renamed or extended; shortening it under existing pages
 * would silently drop them, so the worker refuses to serve (§9: fail closed).
 */
export const ladderFits = (maxLevel: number | null, topLevel = TOP_LEVEL): boolean =>
  maxLevel === null || maxLevel <= topLevel;

export async function maxStoredLevel(): Promise<number | null> {
  const row = await env.DB.prepare('SELECT max(level) AS level FROM revisions').first<{ level: number | null }>();
  return row?.level ?? null;
}

/** The startup check, run by the middleware; a D1 failure is a refusal, not a pass. */
export async function levelsFit(): Promise<boolean> {
  try {
    return ladderFits(await maxStoredLevel());
  } catch {
    return false;
  }
}
