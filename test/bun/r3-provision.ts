/**
 * R3 — provisions the two rehearsal sites into `R3_DATA_ROOT/sites/<id>` through
 * the real control-plane procedure, writes the receipt (ids and paths only), and
 * seeds one signed-in session in each site's own database for the cross-site
 * cookie probes. Also checks the emitted files and modes, the local restricted
 * mode, and that a pre-existing site directory survives a failed attempt.
 * Run as a Bun-built entry (the control build's `cloudflare:workers` shim maps
 * the store's `env` to `src/store/bun-env.ts`).
 */
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import { closeBunEnv, initBunControlEnv } from '../../src/bun/control-env';
import { provisionBunSite, ProvisionBunError } from '../../src/control/provision-bun';
import { createSession } from '../../src/auth/sessions';
import { closeBunDb, openBunDb } from '../../src/store/bun-db';
import { localRestrictedMode } from '../../src/store/projects';
import { closeOpenRegistries, openBunRegistry } from '../../src/store/registry/bun-registry';
import { bunSitePort } from '../../src/store/registry/bun-site';
import { readProvisioningLedger } from '../../src/store/registry/provision';
import type { Operator } from '../../src/store/registry/types';

const dataRootValue = process.env.R3_DATA_ROOT;
if (!dataRootValue) throw new Error('R3_DATA_ROOT is required');
const dataRoot: string = dataRootValue;
const idpUrl = process.env.R3_IDP_URL;
if (!idpUrl) throw new Error('R3_IDP_URL is required');

const registry = openBunRegistry(dataRoot);
initBunControlEnv(registry);
const operator: Operator = { sub: 'r3-provisioner', perms: ['site:create'] };

function result(label: string, ok: boolean, detail: string): void {
  console.log(`R3_RESULT label=${label} rc=${ok ? 0 : 1} ${detail}`);
}

function modeOf(path: string): string {
  return (lstatSync(path).mode & 0o777).toString(8);
}

const SECRET_VALUE = /^[A-Za-z0-9_-]{32,}$/;

interface OidcCheck {
  issuer: string;
  client_id: string;
  client_secret: string;
  project_id?: string;
  agent_client_ids?: string;
  agent_audience?: string;
}

function checkEnvFile(
  file: string,
  siteId: number,
  slug: string,
  domain: string,
  oidc: OidcCheck,
): string[] {
  const errors: string[] = [];
  if (modeOf(file) !== '600') errors.push(`env-mode=${modeOf(file)}`);
  const text = readFileSync(file, 'utf8');
  const lines = text.split('\n');
  if (lines[lines.length - 1] !== '') errors.push('env-trailing-newline');
  const body = lines.slice(0, -1);
  const expected: (string | null)[] = [
    `STRATA_SITE_ID=${siteId}`,
    `STRATA_SITE_SLUG=${slug}`,
    `STRATA_EXPECTED_HOST=${domain}`,
    `OIDC_ISSUER=${oidc.issuer}`,
    `OIDC_CLIENT_ID=${oidc.client_id}`,
    `OIDC_CLIENT_SECRET=${oidc.client_secret}`,
    oidc.project_id ? `OIDC_PROJECT_ID=${oidc.project_id}` : null,
    oidc.agent_client_ids ? `OIDC_AGENT_CLIENT_IDS=${oidc.agent_client_ids}` : null,
    oidc.agent_audience ? `OIDC_AGENT_AUDIENCE=${oidc.agent_audience}` : null,
  ];
  const fixed = expected.filter((line): line is string => line !== null);
  const expectedCount = fixed.length + 2;
  if (body.length !== expectedCount) errors.push(`env-lines=${body.length}/${expectedCount}`);
  for (let index = 0; index < fixed.length && index < body.length; index += 1) {
    if (body[index] !== fixed[index]) errors.push(`env-line-${index + 1}`);
  }
  const secretStart = fixed.length;
  for (const [offset, key] of ['SESSION_SECRET=', 'OPERATOR_TOKEN='].entries()) {
    const line = body[secretStart + offset] ?? '';
    if (!line.startsWith(key) || !SECRET_VALUE.test(line.slice(key.length))) errors.push(`env-${key}`);
  }
  return errors;
}

function checkSiteFiles(
  name: string,
  receipt: {
    site_id: number;
    paths: { db: string; files: string; env: string; unit: string; route: string | null };
  },
  slug: string,
  domain: string,
  oidc: OidcCheck,
): string[] {
  const errors = checkEnvFile(receipt.paths.env, receipt.site_id, slug, domain, oidc).map(
    (error) => `${name}:${error}`,
  );
  const dir = resolve(dataRoot, 'sites', String(receipt.site_id));
  if (modeOf(dir) !== '700') errors.push(`${name}:site-dir-mode=${modeOf(dir)}`);
  if (modeOf(receipt.paths.files) !== '700') errors.push(`${name}:files-mode=${modeOf(receipt.paths.files)}`);
  if (modeOf(receipt.paths.db) !== '600') errors.push(`${name}:db-mode=${modeOf(receipt.paths.db)}`);
  if (modeOf(receipt.paths.unit) !== '600') errors.push(`${name}:unit-mode=${modeOf(receipt.paths.unit)}`);
  const unit = readFileSync(receipt.paths.unit, 'utf8');
  if (!unit.includes(`Environment=STRATA_DATA_DIR=${dir}\n`)) errors.push(`${name}:unit-data-dir`);
  if (!unit.includes(`EnvironmentFile=${dir}/env\n`)) errors.push(`${name}:unit-env-file`);
  if (!receipt.paths.route || modeOf(receipt.paths.route) !== '600') errors.push(`${name}:route-mode`);
  else if (!readFileSync(receipt.paths.route, 'utf8').includes(domain)) errors.push(`${name}:route-domain`);
  return errors;
}

const oidcA: OidcCheck = {
  issuer: idpUrl,
  client_id: 'site-a-client',
  client_secret: 'site-a-client-secret-0123456789abcdef',
  project_id: 'proj-a',
  agent_client_ids: 'agent-a',
  agent_audience: 'proj-a',
};
const oidcB: OidcCheck = {
  issuer: idpUrl,
  client_id: 'site-b-client',
  client_secret: 'site-b-client-secret-0123456789abcdef',
  project_id: 'proj-b',
  agent_client_ids: 'agent-b',
  agent_audience: 'proj-b',
};

try {
  const receiptA = await provisionBunSite(
    operator,
    {
      slug: 'site-a',
      name: 'Rehearsal site A',
      domain: 'a.example.test',
      listen: '127.0.0.1:4611',
      restricted_mode: 'teaser',
      oidc: oidcA,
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
      oidc: oidcB,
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
  const modes: Record<string, string> = {};
  for (const [name, receipt] of [
    ['a', receiptA],
    ['b', receiptB],
  ] as const) {
    const db = openBunDb(receipt.paths.db);
    try {
      modes[name] = await localRestrictedMode(db);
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

  const fileErrors = [
    ...checkSiteFiles('a', receiptA, 'site-a', 'a.example.test', oidcA),
    ...checkSiteFiles('b', receiptB, 'site-b', 'b.example.test', oidcB),
  ];
  result('r3-files-complete', fileErrors.length === 0, `errors=${fileErrors.join(',') || 'none'}`);
  result(
    'r3-restricted-mode-applied',
    modes.a === 'teaser' && modes.b === 'hidden',
    `a=${modes.a} b=${modes.b}`,
  );

  // H1: a pre-existing site directory with a sentinel survives a failed attempt.
  const beforeLedger = await readProvisioningLedger(registry);
  const ids = [
    ...beforeLedger.sites.map((row) => Number(row.id ?? 0)),
    ...beforeLedger.attempts.map((row) => Number(row.id ?? 0)),
  ];
  const next = Math.max(0, ...ids) + 1;
  const sentinelDir = join(resolve(dataRoot), 'sites', String(next));
  mkdirSync(sentinelDir, { mode: 0o700 });
  writeFileSync(join(sentinelDir, 'sentinel.txt'), 'keep', { mode: 0o600 });
  let cleanupThrew = false;
  try {
    await provisionBunSite(
      operator,
      {
        slug: 'site-c',
        name: 'Rehearsal site C',
        domain: 'c.example.test',
        listen: '127.0.0.1:4613',
        oidc: {
          issuer: idpUrl,
          client_id: 'site-c-client',
          client_secret: 'site-c-client-secret-0123456789abcdef',
        },
      },
      bunSitePort,
      dataRoot,
    );
  } catch (error) {
    cleanupThrew = error instanceof ProvisionBunError;
  }
  const sentinelPath = join(sentinelDir, 'sentinel.txt');
  const sentinel = existsSync(sentinelPath) && readFileSync(sentinelPath, 'utf8') === 'keep';
  const afterLedger = await readProvisioningLedger(registry);
  const attemptRow = afterLedger.attempts.find((row) => Number(row.id) === next) as
    | { state?: string; created_dir?: number }
    | undefined;
  result(
    'r3-cleanup-owned-only',
    cleanupThrew && sentinel && attemptRow?.state === 'failed' && attemptRow?.created_dir === 0,
    `sentinel=${sentinel ? 'yes' : 'no'} attempt=${attemptRow?.state ?? 'missing'} created_dir=${attemptRow?.created_dir ?? -1}`,
  );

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
