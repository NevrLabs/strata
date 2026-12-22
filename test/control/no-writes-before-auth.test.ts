/**
 * R2 fix round 1 (design v0.8 §9 K15, L5) — "nothing written" on a refused
 * registry call, on a fresh isolate. The lazy operator seed (D6) runs on the
 * sign-in paths alone; it never runs before a registry request is
 * authenticated. This file's first request is a refused registry call — the
 * other control test files seed their operators in `beforeEach`, which hid
 * the write.
 */
import { describe, expect, it } from 'vitest';

import worker from '../../src/control/worker';

import { controlEnv, countRows } from './env';

const ORIGIN = 'https://control.test';

describe('K15: a refused registry call writes nothing, before any operator is seeded', () => {
  it('an unknown site token on a fresh isolate is the one 404 and seeds no operator and no audit row', async () => {
    const response = await worker.fetch(
      new Request(`${ORIGIN}/_strata/c/registry/sites/self`, {
        headers: { authorization: 'Bearer not-a-known-site-token' },
      }),
      controlEnv(),
    );
    expect(response.status).toBe(404);
    expect(await response.text()).toBe('{"error":"not found"}');
    expect(await countRows('operators')).toBe(0);
    expect(await countRows('registry_audit')).toBe(0);
  });
});
