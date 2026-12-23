/**
 * R3 — §3.2's Bun column as one receipted procedure (design v0.8 §3.2,
 * L13; K16). Steps run in order and each writes a `site_provision` receipt
 * (ids and paths only; a failed step writes its name and an error category and
 * the site tree is discarded). The `sites` row is written last, in one batch
 * with the sealed site token and its SHA-256; the token plaintext lives only
 * in the site's 0600 `env` file (and in memory while sealing).
 *
 * The filesystem / SQLite work is the Bun-site port the caller passes in:
 * `test/control/provision-bun.test.ts` proves the failed step with a fake
 * port in Workers D1, and the Bun harness drives `bunSitePort`.
 */
import { randomToken } from '../auth/cookies';
import { nextSiteId, recordProvisionStep, registerProvisionedSite } from '../store/registry/provision';
import {
  requirePerm,
  type Operator,
  type RestrictedMode,
  type SiteHome,
  type SiteTarget,
} from '../store/registry/types';

export interface CreateSiteDatabaseOptions {
  migrationsDir?: string;
  restrictedMode?: RestrictedMode;
}

export interface BunSitePort {
  createDatabase(
    dataRoot: string,
    siteId: number,
    options?: CreateSiteDatabaseOptions,
  ): Promise<{ path: string; dir: string }>;
  createFiles(dataRoot: string, siteId: number): Promise<{ path: string }>;
  writeEnv(dataRoot: string, siteId: number, content: string): Promise<{ path: string }>;
  writeUnit(dataRoot: string, siteId: number, content: string): Promise<{ path: string }>;
  writeRoute(dataRoot: string, siteId: number, content: string): Promise<{ path: string }>;
  discard(dataRoot: string, siteId: number): Promise<void>;
}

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

const ENV_VALUE = /^[^\r\n]*$/;

function envValue(key: string, value: string): string {
  if (typeof value !== 'string' || !ENV_VALUE.test(value)) {
    throw new Error(`provision-bun: ${key} must be a single-line string`);
  }
  return value;
}

function categoryOf(error: unknown): string {
  if (error && typeof error === 'object') {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string' && code !== '') return code;
    if (error instanceof Error && error.name) return error.name;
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
  const listen = input.listen ?? '127.0.0.1:4321';
  parseListen(listen);
  const domain = input.domain ?? null;

  const siteId = await nextSiteId(operator);
  const siteDir = `${dataRoot.replace(/\/+$/, '')}/sites/${siteId}`;
  const steps: string[] = [];

  const step = async <T>(
    name: string,
    fn: () => Promise<T>,
    detail: (value: T) => Record<string, unknown>,
  ): Promise<T> => {
    try {
      const value = await fn();
      await recordProvisionStep(operator, {
        site_id: siteId,
        step: name,
        status: 'ok',
        detail: detail(value),
      });
      steps.push(name);
      return value;
    } catch (error) {
      const category = categoryOf(error);
      try {
        await recordProvisionStep(operator, {
          site_id: siteId,
          step: name,
          status: 'failed',
          detail: { error_category: category },
        });
      } catch {
        // The failed receipt is best-effort after the first failure; the row is never written.
      }
      throw new ProvisionBunError(name, category);
    }
  };

  try {
    const database = await step(
      'database',
      () => port.createDatabase(dataRoot, siteId, { migrationsDir: input.migrations_dir }),
      (value) => ({ db_ref: value.path }),
    );
    const files = await step('files', () => port.createFiles(dataRoot, siteId), (value) => ({
      files_ref: value.path,
    }));
    await step(
      'sign-in',
      async () => ({ issuer: oidc.issuer, client_id: oidc.client_id }),
      (value) => ({ oidc_issuer: value.issuer, oidc_client_ref: value.client_id }),
    );
    const operatorToken = randomToken(32);
    await step(
      'operator-token',
      async () => ({ kind: 'site_operator' }),
      (value) => ({ secret_kind: value.kind }),
    );
    const sessionSecret = randomToken(32);
    const env = [
      `${SITE_ID_PLACEHOLDER}=${siteId}`,
      `STRATA_SITE_SLUG=${envValue('slug', input.slug)}`,
      ...(domain ? [`STRATA_SITE_HOST=${envValue('domain', domain)}`] : []),
      `OIDC_ISSUER=${envValue('oidc.issuer', oidc.issuer)}`,
      `OIDC_CLIENT_ID=${envValue('oidc.client_id', oidc.client_id)}`,
      `OIDC_CLIENT_SECRET=${envValue('oidc.client_secret', oidc.client_secret)}`,
      ...(oidc.project_id ? [`OIDC_PROJECT_ID=${envValue('oidc.project_id', oidc.project_id)}`] : []),
      ...(oidc.agent_client_ids
        ? [`OIDC_AGENT_CLIENT_IDS=${envValue('oidc.agent_client_ids', oidc.agent_client_ids)}`]
        : []),
      ...(oidc.agent_audience
        ? [`OIDC_AGENT_AUDIENCE=${envValue('oidc.agent_audience', oidc.agent_audience)}`]
        : []),
      `SESSION_SECRET=${sessionSecret}`,
      `OPERATOR_TOKEN=${operatorToken}`,
      '',
    ].join('\n');
    const envFile = await step(
      'runtime-secrets',
      () => port.writeEnv(dataRoot, siteId, env),
      (value) => ({ env: value.path }),
    );
    const unit = await step(
      'process',
      () => port.writeUnit(dataRoot, siteId, systemdUnit(siteId, input.slug, siteDir, listen)),
      (value) => ({ unit: value.path, listen }),
    );
    const route = await step(
      'domain',
      async () =>
        domain
          ? port.writeRoute(dataRoot, siteId, reverseProxyRoute(siteId, input.slug, domain, listen))
          : null,
      (value) => ({ domain, route: value?.path ?? null }),
    );

    const site = await (async () => {
      try {
        return await registerProvisionedSite(operator, {
          id: siteId,
          slug: input.slug,
          name: input.name,
          domain,
          target: input.target ?? 'auto',
          repo: input.repo ?? null,
          push_subject: input.push_subject ?? null,
          push_audience: input.push_audience ?? null,
          home: input.home ?? 'docs',
          restricted_mode: input.restricted_mode ?? 'hidden',
          db_ref: database.path,
          files_ref: files.path,
          oidc_issuer: oidc.issuer,
          oidc_client_ref: oidc.client_id,
          oidc_client_secret: oidc.client_secret,
          operator_token: operatorToken,
        });
      } catch (error) {
        const category = categoryOf(error);
        try {
          await recordProvisionStep(operator, {
            site_id: siteId,
            step: 'register',
            status: 'failed',
            detail: { error_category: category },
          });
        } catch {
          // Nothing more can be recorded without a registry.
        }
        throw new ProvisionBunError('register', category);
      }
    })();
    steps.push('register');
    return {
      site_id: site.id,
      slug: site.slug,
      runtime: 'bun',
      trace_id: '',
      listen,
      paths: {
        db: database.path,
        files: files.path,
        env: envFile.path,
        unit: unit.path,
        route: route?.path ?? null,
      },
      steps,
    };
  } catch (error) {
    await port.discard(dataRoot, siteId).catch(() => undefined);
    throw error;
  }
}
