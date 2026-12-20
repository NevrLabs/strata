/**
 * B2: fills the Bun HTTP probe's fresh data directory through the real store
 * (not raw SQL) before the server starts: the migrations' published `/` seed is
 * already there; this adds a published level-2 page, a published level-4 page,
 * a cleared session for the fail-closed audit probe and two attachments (one
 * public, one hidden) for the K10/K13 probes.
 *
 *   STRATA_DATA_DIR=/abs/path bun test ./test/bun/http-seed.test.ts
 */
import { expect, it, mock } from 'bun:test';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { env, initBunEnv } from '../../src/store/bun-env';
import { createFileStore } from '../../src/store/bun-files';

const dataDir = process.env.STRATA_DATA_DIR;
if (!dataDir) throw new Error('STRATA_DATA_DIR is required');

initBunEnv(dataDir);
mock.module('cloudflare:workers', () => ({ env }));
mock.module('virtual:strata/config', () => ({
  LEVELS: ['Public', 'Internal', 'Confidential', 'Restricted'],
  TOP_LEVEL: 4,
}));

it('seeds the Bun HTTP probe data directory through the real store', async () => {
  const { publishRevision, saveRevision } = await import('../../src/store/write');
  const { createSession } = await import('../../src/auth/sessions');
  const { getPage } = await import('../../src/store/pages');
  const { createAttachment } = await import('../../src/store/attachments');
  const operator = {
    kind: 'system' as const,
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

  const filesDir = join(dataDir, 'files');
  const files = createFileStore(filesDir);
  const seedObject = async (key: string, body: string): Promise<void> => {
    const digest = createHash('sha256').update(key, 'utf8').digest('hex');
    writeFileSync(join(filesDir, digest), body, { mode: 0o600 });
    const stored = await files.get(key);
    if (!stored) throw new Error(`seeded object ${key} is not readable through createFileStore`);
    const read = new TextDecoder().decode(new Uint8Array(await stored.arrayBuffer()));
    if (read !== body) throw new Error(`seeded object ${key} bytes differ`);
  };

  const publicPage = await getPage(operator, '/');
  if (!publicPage) throw new Error('the migration seed page / is missing');
  const publicBody = 'b2-public-image-bytes';
  // The project is the object key's prefix (§4.2): the store records the
  // attachment under `<project id>/<key>` for the key it is given, so the
  // object is stored there and the key passed without the prefix.
  await seedObject(`${publicPage.project_id}/b2/logo.png`, publicBody);
  const publicAttachment = await createAttachment(operator, publicPage.id, {
    r2Key: 'b2/logo.png',
    sniffedType: 'image/png',
    bytes: publicBody.length,
    sha256: 'b2-public-sha',
  });

  const secretPage = await getPage(operator, '/top-secret');
  if (!secretPage) throw new Error('the seeded /top-secret page is missing');
  const hiddenBody = 'b2-hidden-image-bytes';
  await seedObject(`${secretPage.project_id}/b2/secret.png`, hiddenBody);
  const hiddenAttachment = await createAttachment(operator, secretPage.id, {
    r2Key: 'b2/secret.png',
    sniffedType: 'image/png',
    bytes: hiddenBody.length,
    sha256: 'b2-hidden-sha',
  });

  writeFileSync(join(dataDir, 'attachment-public-id.txt'), String(publicAttachment));
  writeFileSync(join(dataDir, 'attachment-hidden-id.txt'), String(hiddenAttachment));
  writeFileSync(join(dataDir, 'attachment-body.txt'), publicBody);

  const now = Math.floor(Date.now() / 1000);
  const { DB } = env;
  const cookie = await createSession(
    { DB },
    {
      sub: 'b2-reader',
      name: 'B2 reader',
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
    `B2_RESULT label=seed rc=0 internal_revision=${internal.revision_id} secret_revision=${secret.revision_id} public_attachment=${publicAttachment} hidden_attachment=${hiddenAttachment} session_cookie_bytes=${cookie.length}`,
  );
  expect(cookie.length).toBeGreaterThan(16);
});
