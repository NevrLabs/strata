/**
 * Spike #46b-2: fills the HTTP spike's fresh data directory through the real
 * store (not raw SQL) before the server starts: the migrations' published `/`
 * seed is already there, this adds a published level-2 page (hidden to an
 * anonymous reader), a published level-4 page and a seeded cleared session
 * for the K12 named-read audit probe.
 *
 *   STRATA_DATA_DIR=/abs/path bun test ./test/bun/http-seed.test.ts
 */
// @ts-expect-error Bun-only module; this tree has no @types/bun in the spike.
import { expect, it, mock } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { env, initBunEnv } from '../../src/store/bun-env';

const dataDir = process.env.STRATA_DATA_DIR;
if (!dataDir) throw new Error('STRATA_DATA_DIR is required');

// Same initialisation as the server entry: migrate once, then expose the DB.
initBunEnv(dataDir);
mock.module('cloudflare:workers', () => ({ env }));
mock.module('virtual:strata/config', () => ({
  LEVELS: ['Public', 'Internal', 'Confidential', 'Restricted'],
  TOP_LEVEL: 4,
}));

it('seeds the HTTP spike data directory through the real store', async () => {
  const { publishRevision, saveRevision } = await import('../../src/store/write');
  const { createSession } = await import('../../src/auth/sessions');
  const operator = {
    kind: 'system',
    sub: 'operator',
    clearance: 4,
    perms: ['page:write', 'page:classify', 'space:manage'],
  };

  const internal = await saveRevision(operator, {
    path: '/internal',
    title: 'Internal notes',
    level: 2,
    order: 1,
    description: '',
    body_md: '# Internal notes\n\nHidden at level 2.\n',
    base_revision_id: null,
  });
  await publishRevision(operator, {
    path: '/internal',
    revision_id: internal.revision_id,
    base_published_revision_id: null,
  });

  const secret = await saveRevision(operator, {
    path: '/top-secret',
    title: 'Top secret',
    level: 4,
    order: 2,
    description: '',
    body_md: '# Top secret\n\nLevel 4 body.\n',
    base_revision_id: null,
  });
  await publishRevision(operator, {
    path: '/top-secret',
    revision_id: secret.revision_id,
    base_published_revision_id: null,
  });

  const now = Math.floor(Date.now() / 1000);
  const cookie = await createSession(
    { DB: env.DB },
    {
      sub: 'spike-reader',
      name: 'Spike reader',
      clearance: 4,
      perms: [],
      refreshEnc: null,
      idTokenEnc: null,
      accessExp: now + 3600,
      expiresAt: now + 3600,
    },
  );
  writeFileSync(join(dataDir, 'session-cookie.txt'), cookie);
  console.log(
    `SPIKE_RESULT label=seed rc=0 internal_revision=${internal.revision_id} secret_revision=${secret.revision_id} session_cookie_bytes=${cookie.length}`,
  );
  expect(cookie.length).toBeGreaterThan(16);
});
