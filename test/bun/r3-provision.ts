/**
 * R3 — provisions the two rehearsal sites into `R3_DATA_ROOT/sites/<id>` through
 * the real control-plane procedure, writes the receipt (ids and paths only), and
 * seeds one signed-in session in each site's own database for the cross-site
 * cookie probes. Run as a Bun-built entry (the control build's `cloudflare:workers`
 * shim maps the store's `env` to `src/store/bun-env.ts`).
 */
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { closeBunEnv, initBunControlEnv } from '../../src/bun/control-env';
import { provisionBunSite } from '../../src/control/provision-bun';
import { createSession } from '../../src/auth/sessions';
import { closeBunDb, openBunDb } from '../../src/store/bun-db';
import { closeOpenRegistries, openBunRegistry } from '../../src/store/registry/bun-registry';
import { bunSitePort } from '../../src/store/registry/bun-site';
import type { Operator } from '../../src/store/registry/types';

const dataRoot = process.env.R3_DATA_ROOT;
if (!dataRoot) throw new Error('R3_DATA_ROOT is required');
const idpUrl = process.env.R3_IDP_URL;
if (!idpUrl) throw new Error('R3_IDP_URL is required');

const registry = openBunRegistry(dataRoot);
initBunControlEnv(registry);
const operator: Operator = { sub: 'r3-provisioner', perms: ['site:create'] };

try {
  const receiptA = await provisionBunSite(
    operator,
    {
      slug: 'site-a',
      name: 'Rehearsal site A',
      domain: 'a.example.test',
      listen: '127.0.0.1:4611',
      oidc: {
        issuer: idpUrl,
        client_id: 'site-a-client',
        client_secret: 'site-a-client-secret-0123456789abcdef',
        project_id: 'proj-a',
        agent_client_ids: 'agent-a',
        agent_audience: 'proj-a',
      },
    },
    bunSitePort,
    dataRoot,
  );
  const receiptB = await provisionBunSite(
    operator,
    {
      slug: 'site-b',
      name: 'Rehearsal site B',
      domain: 'b.example.test',
      listen: '127.0.0.1:4612',
      oidc: {
        issuer: idpUrl,
        client_id: 'site-b-client',
        client_secret: 'site-b-client-secret-0123456789abcdef',
        project_id: 'proj-b',
        agent_client_ids: 'agent-b',
        agent_audience: 'proj-b',
      },
    },
    bunSitePort,
    dataRoot,
  );

  const receipts = { a: receiptA, b: receiptB };
  writeFileSync(join(dataRoot, 'receipt.json'), `${JSON.stringify(receipts, null, 2)}\n`, {
    mode: 0o600,
  });
  // The receipt in the provisioning log too: K16's grep covers logs as well.
  console.log(`r3-receipt ${JSON.stringify(receipts)}`);

  const now = Math.floor(Date.now() / 1000);
  for (const [name, receipt] of [
    ['a', receiptA],
    ['b', receiptB],
  ] as const) {
    const db = openBunDb(receipt.paths.db);
    try {
      const cookie = await createSession(
        { DB: db },
        {
          sub: `reader-${name}`,
          name: `Rehearsal reader ${name.toUpperCase()}`,
          clearance: 4,
          perms: ['page:write', 'page:classify', 'space:manage'],
          refreshEnc: null,
          idTokenEnc: null,
          accessExp: now + 3600,
          expiresAt: now + 7200,
        },
      );
      writeFileSync(join(dataRoot, `cookie-${name}.txt`), `${cookie}\n`, { mode: 0o600 });
    } finally {
      closeBunDb(db);
    }
  }

  writeFileSync(
    join(dataRoot, 'sites.env'),
    [
      `R3_SITE_A_ID=${receiptA.site_id}`,
      `R3_SITE_B_ID=${receiptB.site_id}`,
      `R3_SITE_A_DIR=${dirname(receiptA.paths.db)}`,
      `R3_SITE_B_DIR=${dirname(receiptB.paths.db)}`,
      '',
    ].join('\n'),
    { mode: 0o600 },
  );
  console.log(`r3-provision: sites ${receiptA.site_id} and ${receiptB.site_id} provisioned`);
} finally {
  closeBunEnv();
  closeOpenRegistries();
}
