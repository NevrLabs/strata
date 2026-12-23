/**
 * R3 — §3.2's Bun column as one receipted procedure (design v0.8 §3.2,
 * L13; K16). Steps run in order and each writes a `site_provision` receipt
 * (ids and paths only; a failed step writes its name and an error category).
 * The `sites` row is written last, in one batch with the sealed site token
 * and its SHA-256; the token plaintext lives only in the site's 0600 `env`
 * file (and in memory while sealing).
 *
 * H1: the site id is claimed in the registry (`provision_attempts`) before any
 * file exists, the directory is created exclusively by the port, and the tree
 * is discarded only for an attempt that recorded creating it; a failed discard
 * is its own failed step. H5: every input is validated before the first side
 * effect, the env text is built inside its audited step, and every receipt
 * carries the attempt's `trace_id`. H9: `resolve(dataRoot)` once, so the unit
 * and the port name the same tree. H10: values systemd's `EnvironmentFile`
 * parser would alter are refused before anything is written.
 *
 * The filesystem / SQLite work is the Bun-site port the caller passes in:
 * `test/control/provision-bun.test.ts` proves the steps with a fake port in
 * Workers D1, and the Bun harness drives `bunSitePort`.
 */
import { join, resolve } from 'node:path';

import { randomToken } from '../auth/cookies';
import type { BunSitePort, CreateSiteDatabaseOptions } from '../store/registry/bun-site';
import {
  claimProvisionAttempt,
  completeProvisionAttempt,
  failProvisionAttempt,
  listStaleProvisionAttempts,
  markAttemptDirectory,
  recordProvisionStep,
  registerProvisionedSite,
} from '../store/registry/provision';
import {
  requirePerm,
  type Operator,
  type RestrictedMode,
  type SiteHome,
  type SiteTarget,
} from '../store/registry/types';

export type { BunSitePort, CreateSiteDatabaseOptions };

export interface ProvisionBunOidcInput {
  issuer: string;
  client_id: string;
  client_secret: string;
  project_id?: string;
  agent_client_ids?: string;
  agent_audience?: string;
}

export interface ProvisionBunInput {
  slug: string;
  name: string;
  domain?: string | null;
  repo?: string | null;
  push_subject?: string | null;
  push_audience?: string | null;
  home?: SiteHome;
  restricted_mode?: RestrictedMode;
  target?: SiteTarget;
  listen?: string;
  oidc: ProvisionBunOidcInput;
  migrations_dir?: string;
}

export interface ProvisionBunReceipt {
  site_id: number;
  slug: string;
  runtime: 'bun';
  trace_id: string;
  listen: string;
  paths: {
    db: string;
    files: string;
    env: string;
    unit: string;
    route: string | null;
  };
  steps: string[];
}

export class ProvisionBunError extends Error {
  constructor(
    readonly step: string,
    readonly category: string,
  ) {
    super(`bun provisioning failed at ${step} (${category})`);
    this.name = 'ProvisionBunError';
  }
}

/** H10: a value systemd's `EnvironmentFile` parser would alter (or that spans lines) is refused. */
const ENV_SAFE = /^\S(?:[^\\"\r\n]*\S)?$/;

function assertEnvValue(key: string, value: unknown): string {
  if (typeof value !== 'string' || value === '' || !ENV_SAFE.test(value)) {
    throw new Error(
      `provision-bun: ${key} cannot be written to the env file (no newline, backslash, double quote or surrounding whitespace)`,
    );
  }
  return value;
}

/** H5: the fixed set of step names a receipt may carry. */
const STEPS = new Set([
  'validate',
  'database',
  'files',
  'sign-in',
  'operator-token',
  'runtime-secrets',
  'process',
  'domain',
  'register',
  'cleanup',
]);

/** H5: the fixed set of failure categories (a code family or a known error name, never a message). */
function categoryOf(error: unknown): string {
  if (error && typeof error === 'object') {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string' && code !== '') {
      if (code === 'EEXIST') return 'exists';
      if (code === 'EACCES' || code === 'EPERM') return 'permission';
      if (/^E[A-Z0-9_]+$/.test(code)) return 'io';
    }
    if (error instanceof Error && ['Error', 'TypeError', 'RangeError', 'SyntaxError', 'RegistryError'].includes(error.name)) {
      return error.name;
    }
  }
  return 'unknown';
}

function parseListen(listen: string): { host: string; port: number } {
  const match = listen.trim().match(/^([A-Za-z0-9.-]+):(\d{1,5})$/);
  if (!match) throw new Error(`provision-bun: listen ${JSON.stringify(listen)} must be host:port`);
  const port = Number(match[2]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`provision-bun: listen port ${match[2]} is out of range`);
  }
  return { host: match[1], port };
}

interface ValidatedInput {
  slug: string;
  name: string;
  domain: string;
  listen: string;
  restrictedMode: RestrictedMode;
  oidc: ProvisionBunOidcInput;
}

/** H2/H5/H10: every check that can refuse the call, before any side effect. */
function validateInput(input: ProvisionBunInput): ValidatedInput {
  if (typeof input.slug !== 'string' || input.slug.trim() === '') {
    throw new Error('provision-bun: slug is required');
  }
  if (typeof input.name !== 'string' || input.name.trim() === '') {
    throw new Error('provision-bun: name is required');
  }
  const oidc = input.oidc;
  if (!oidc || typeof oidc.issuer !== 'string' || oidc.issuer === '') {
    throw new Error('provision-bun: oidc.issuer is required');
  }
  if (typeof oidc.client_id !== 'string' || oidc.client_id === '') {
    throw new Error('provision-bun: oidc.client_id is required');
  }
  if (typeof oidc.client_secret !== 'string' || oidc.client_secret === '') {
    throw new Error('provision-bun: oidc.client_secret is required');
  }
  // H2: a provisioned site boots only under its expected hostname.
  const domain = (input.domain ?? '').trim();
  if (domain === '') throw new Error('provision-bun: domain is required (STRATA_EXPECTED_HOST)');
  const listen = input.listen ?? '127.0.0.1:4321';
  parseListen(listen);
  const restrictedMode: RestrictedMode = input.restricted_mode ?? 'hidden';
  if (restrictedMode !== 'hidden' && restrictedMode !== 'teaser') {
    throw new Error(`provision-bun: restricted_mode ${JSON.stringify(restrictedMode)} is not hidden or teaser`);
  }
  const values: [string, string | undefined][] = [
    ['slug', input.slug],
    ['domain', domain],
    ['oidc.issuer', oidc.issuer],
    ['oidc.client_id', oidc.client_id],
    ['oidc.client_secret', oidc.client_secret],
    ['oidc.project_id', oidc.project_id],
    ['oidc.agent_client_ids', oidc.agent_client_ids],
    ['oidc.agent_audience', oidc.agent_audience],
  ];
  for (const [key, value] of values) {
    if (value !== undefined) assertEnvValue(key, value);
  }
  return { slug: input.slug, name: input.name, domain, listen, restrictedMode, oidc };
}

function systemdUnit(id: number, slug: string, siteDir: string, listen: string): string {
  const { host, port } = parseListen(listen);
  return [
    '[Unit]',
    `Description=Strata site ${slug} (#${id})`,
    'After=network.target',
    '',
    '[Service]',
    'Type=simple',
    'User=strata',
    'WorkingDirectory=/app',
    `Environment=STRATA_DATA_DIR=${siteDir}`,
    `Environment=HOST=${host}`,
    `Environment=PORT=${port}`,
    `EnvironmentFile=${siteDir}/env`,
    'ExecStart=/usr/local/bin/bun /app/dist/server/entry.mjs',
    'Restart=on-failure',
    '',
    '[Install]',
    'WantedBy=multi-user.target',
    '',
  ].join('\n');
}

function reverseProxyRoute(id: number, slug: string, domain: string, listen: string): string {
  return [
    `# Strata site ${slug} (#${id}) — reverse-proxy route`,
    `${domain} -> http://${listen}`,
    '',
  ].join('\n');
}

const SITE_ID_PLACEHOLDER = 'STRATA_SITE_ID';

/**
 * Runs `site:create`'s provisioning on Bun. `dataRoot` is the control plane's
 * data directory (the one holding `registry.db`); the site tree is
 * `<dataRoot>/sites/<id>/`.
 */
export async function provisionBunSite(
  operator: Operator,
  input: ProvisionBunInput,
  port: BunSitePort,
  dataRoot: string,
): Promise<ProvisionBunReceipt> {
  requirePerm(operator, 'site:create');
  const traceId = randomToken(16);
  // H9: one spelling of the root for every path the procedure and the port build.
  const root = resolve(dataRoot);

  // H5/H10: every input is validated before the first side effect.
  let fields: ValidatedInput;
  try {
    fields = validateInput(input);
  } catch (error) {
    const category = categoryOf(error);
    await recordProvisionStep(operator, {
      site_id: null,
      trace_id: traceId,
      step: 'validate',
      status: 'failed',
      detail: { error_category: category },
    }).catch(() => undefined);
    throw new ProvisionBunError('validate', category);
  }
  const { slug, name, domain, listen, oidc, restrictedMode } = fields;

  // H1: a crash mid-attempt leaves a `provisioning` row; the next attempt
  // retires it and removes its tree only when that attempt created the tree.
  for (const stale of await listStaleProvisionAttempts(operator)) {
    if (stale.created_dir === 1) await port.discard(root, stale.site_id).catch(() => undefined);
    await failProvisionAttempt(operator, stale.trace_id).catch(() => undefined);
  }

  const siteId = await claimProvisionAttempt(operator, traceId);
  const siteDir = join(root, 'sites', String(siteId));
  const steps: string[] = [];
  let createdDir = false;

  const receipt = (
    stepName: string,
    status: 'ok' | 'failed',
    detail: Record<string, unknown>,
  ): Promise<void> =>
    recordProvisionStep(operator, {
      site_id: siteId,
      trace_id: traceId,
      step: stepName,
      status,
      detail,
    });

  const step = async <T>(
    stepName: string,
    fn: () => Promise<T>,
    detail: (value: T) => Record<string, unknown>,
  ): Promise<T> => {
    if (!STEPS.has(stepName)) throw new Error(`provision-bun: unknown step ${stepName}`);
    try {
      const value = await fn();
      await receipt(stepName, 'ok', detail(value));
      steps.push(stepName);
      return value;
    } catch (error) {
      const category = categoryOf(error);
      await receipt(stepName, 'failed', { error_category: category }).catch(() => undefined);
      throw new ProvisionBunError(stepName, category);
    }
  };

  try {
    const database = await step(
      'database',
      async () => {
        // H1: the tree is created exclusively; only an attempt that created it
        // records `created_dir = 1` and may discard it later.
        const { dir } = await port.createDirectory(root, siteId);
        await markAttemptDirectory(operator, traceId, dir);
        createdDir = true;
        return port.createDatabase(root, siteId, {
          migrationsDir: input.migrations_dir,
          restrictedMode,
        });
      },
      (value) => ({ db_ref: value.path }),
    );
    const files = await step('files', () => port.createFiles(root, siteId), (value) => ({
      files_ref: value.path,
    }));
    await step(
      'sign-in',
      async () => ({ issuer: oidc.issuer, client_id: oidc.client_id }),
      (value) => ({ oidc_issuer: value.issuer, oidc_client_ref: value.client_id }),
    );
    await step(
      'operator-token',
      async () => ({ kind: 'site_operator' }),
      (value) => ({ secret_kind: value.kind }),
    );
    // H5: the env text is built inside its audited step, so a value that cannot
    // be written fails as a step rather than after the receipts above it.
    const runtime = await step(
      'runtime-secrets',
      async () => {
        const operatorToken = randomToken(32);
        const sessionSecret = randomToken(32);
        const env = [
          `${SITE_ID_PLACEHOLDER}=${siteId}`,
          `STRATA_SITE_SLUG=${assertEnvValue('slug', slug)}`,
          `STRATA_EXPECTED_HOST=${assertEnvValue('domain', domain)}`,
          `OIDC_ISSUER=${assertEnvValue('oidc.issuer', oidc.issuer)}`,
          `OIDC_CLIENT_ID=${assertEnvValue('oidc.client_id', oidc.client_id)}`,
          `OIDC_CLIENT_SECRET=${assertEnvValue('oidc.client_secret', oidc.client_secret)}`,
          ...(oidc.project_id ? [`OIDC_PROJECT_ID=${assertEnvValue('oidc.project_id', oidc.project_id)}`] : []),
          ...(oidc.agent_client_ids
            ? [`OIDC_AGENT_CLIENT_IDS=${assertEnvValue('oidc.agent_client_ids', oidc.agent_client_ids)}`]
            : []),
          ...(oidc.agent_audience
            ? [`OIDC_AGENT_AUDIENCE=${assertEnvValue('oidc.agent_audience', oidc.agent_audience)}`]
            : []),
          `SESSION_SECRET=${sessionSecret}`,
          `OPERATOR_TOKEN=${operatorToken}`,
          '',
        ].join('\n');
        const written = await port.writeEnv(root, siteId, env);
        return { path: written.path, operatorToken };
      },
      (value) => ({ env: value.path }),
    );
    const unit = await step(
      'process',
      () => port.writeUnit(root, siteId, systemdUnit(siteId, slug, siteDir, listen)),
      (value) => ({ unit: value.path, listen }),
    );
    const route = await step(
      'domain',
      async () => port.writeRoute(root, siteId, reverseProxyRoute(siteId, slug, domain, listen)),
      (value) => ({ domain, route: value?.path ?? null }),
    );

    const site = await (async () => {
      try {
        return await registerProvisionedSite(operator, {
          id: siteId,
          trace_id: traceId,
          slug,
          name,
          domain,
          target: input.target ?? 'auto',
          repo: input.repo ?? null,
          push_subject: input.push_subject ?? null,
          push_audience: input.push_audience ?? null,
          home: input.home ?? 'docs',
          restricted_mode: restrictedMode,
          db_ref: database.path,
          files_ref: files.path,
          oidc_issuer: oidc.issuer,
          oidc_client_ref: oidc.client_id,
          oidc_client_secret: oidc.client_secret,
          operator_token: runtime.operatorToken,
        });
      } catch (error) {
        const category = categoryOf(error);
        await receipt('register', 'failed', { error_category: category }).catch(() => undefined);
        throw new ProvisionBunError('register', category);
      }
    })();
    steps.push('register');
    await completeProvisionAttempt(operator, traceId).catch(() => undefined);
    return {
      site_id: site.id,
      slug: site.slug,
      runtime: 'bun',
      trace_id: traceId,
      listen,
      paths: {
        db: database.path,
        files: files.path,
        env: runtime.path,
        unit: unit.path,
        route: route?.path ?? null,
      },
      steps,
    };
  } catch (error) {
    await failProvisionAttempt(operator, traceId).catch(() => undefined);
    // H1: discard only the tree this attempt created; a failed discard is a
    // failed step with its own receipt, never a silent leak.
    // MUTATION (H1): the ownership check removed — discard unconditionally.
    if (createdDir || siteId > 0) {
      try {
        await port.discard(root, siteId);
      } catch (cleanupError) {
        const category = categoryOf(cleanupError);
        await receipt('cleanup', 'failed', { error_category: category }).catch(() => undefined);
        throw new ProvisionBunError('cleanup', category);
      }
    }
    throw error;
  }
}
