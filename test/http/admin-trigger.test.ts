/**
 * N3 — `POST /_strata/admin/trigger` (design v0.8 §6.4; K15): the manual trigger's operator
 * gate — the one 404 for a missing or wrong token, 503 without a control plane, 400 for a bad
 * body. The trigger itself (`src/sync/tick.ts`) is `test/sync/trigger.test.ts`.
 */
import { env } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';

import { POST } from '../../src/plugin/routes/admin-trigger';
import { applyProjects } from '../../src/store/projects';
import { anonymousReader } from '../../src/store/types';
import { operator } from '../store/fixtures';
import { fakeContext } from './context';

const TOKEN = 'test-operator-token';

const post = async (body: unknown, token?: string, cookie?: string) => {
  const headers: Record<string, string> = token === undefined ? {} : { authorization: `Bearer ${TOKEN}` };
  if (token !== undefined && token !== TOKEN) headers.authorization = `Bearer ${token}`;
  if (cookie !== undefined) headers.cookie = cookie;
  const { context, rewrites } = fakeContext({ reader: anonymousReader, method: 'POST', body, headers });
  return { response: await POST(context), rewrites };
};

describe('N3 — POST /_strata/admin/trigger (§6.4)', () => {
  it('K15: answers the one 404 — not a 401 — for a missing or wrong token, and no cookie is honoured', async () => {
    // A cookie beside no bearer authorises nothing: the route never reads one (K8).
    for (const [token, cookie] of [
      [undefined, undefined],
      ['wrong', undefined],
      ['', undefined],
      [undefined, '***'],
    ] as const) {
      const { response, rewrites } = await post({ project: 'root' }, token, cookie);
      expect(response.status).toBe(404);
      expect(rewrites).toEqual(['/404']);
    }
  });

  it('a bad body is 400 before anything else; without a control plane a projected project\'s trigger is 503', async () => {
    expect((await post('not an object', TOKEN)).response.status).toBe(400);
    expect((await post({}, TOKEN)).response.status).toBe(400);
    expect((await post({ project: 7 }, TOKEN)).response.status).toBe(400);
    // A project the control plane has projected (a registry id) and no control plane to call.
    await applyProjects(operator(), [{ slug: 'root', registry_id: 7 }]);
    const response = await post({ project: 'root' }, TOKEN);
    expect(response.response.status).toBe(503);
    expect(await response.response.json()).toEqual({ error: 'the control plane is not configured' });
  });

  it('n3-trigger-route-unreachable-502: a control plane that cannot be reached is the 502, not an unhandled 500', async () => {
    await applyProjects(operator(), [{ slug: 'root', registry_id: 7 }]);
    const settings = env as unknown as { STRATA_REGISTRY_URL?: string };
    settings.STRATA_REGISTRY_URL = 'https://control.test';
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('Network connection lost.');
    });
    try {
      const { response } = await post({ project: 'root' }, TOKEN);
      expect(response.status).toBe(502);
      expect(await response.json()).toEqual({ error: 'the control plane could not record the build' });
    } finally {
      vi.unstubAllGlobals();
      delete settings.STRATA_REGISTRY_URL;
    }
  });
});
