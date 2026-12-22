/**
 * R1 — the registry store's types (design v0.8 §4.1, L5, L14). `Operator` is
 * the registry's `Reader`-shaped actor: every exported store function takes
 * one and records its `sub`; permission enforcement lives at the routes (R2)
 * through `requirePerm`.
 */

export type RegistryPerm = 'site:create' | 'site:admin' | 'build:run';

export interface Operator {
  sub: string | null;
  perms: readonly RegistryPerm[];
}

/** The process's own writes: no sub, no permissions. */
export const systemActor: Operator = { sub: null, perms: [] };

export class RegistryError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'RegistryError';
  }
}

/**
 * F1/F5/F10: one place a database conflict — a UNIQUE index or the projects
 * no-overlap trigger — becomes the registry's 409. Any other failure rethrows.
 */
const CONFLICT = /UNIQUE constraint failed|project prefixes must not overlap/i;
export function translateConflict(error: unknown, message: string): never {
  if (error instanceof Error && CONFLICT.test(error.message)) {
    throw new RegistryError(409, message);
  }
  throw error;
}

/** K7/K8/K15's enforcement point for R2's routes and tools (L5). */
export function requirePerm(operator: Operator, perm: RegistryPerm): void {
  if (!operator.perms.includes(perm)) {
    throw new RegistryError(403, `missing permission ${perm}`, { perm });
  }
}

export type SiteRuntime = 'cloudflare' | 'bun';
export type SiteTarget = 'auto' | 's3' | 'cloudflare' | 'docker';
export type SiteHome = 'docs' | 'site';
export type RestrictedMode = 'hidden' | 'teaser';
export type ProjectSourceKind = 'github_push' | 'github_pull' | 'upload' | 'wysiwyg' | 'compiler';
export type BuildKind = 'ingest' | 'site' | 'deploy';
export type BuildTrigger = 'push' | 'pull' | 'manual' | 'publish' | 'upload' | 'code_commit';
export type BuildState =
  | 'queued'
  | 'running'
  | 'staged'
  | 'switching'
  | 'active'
  | 'failed'
  | 'refused'
  | 'stale';
export type BuildRunner = 'local' | 'hosted';
export type BuildMode = 'static' | 'server';
export type DeployKind = 'deploy' | 'withdrawal';
export type DeployState = 'pending' | 'switching' | 'active' | 'done' | 'failed';
export type RegistrySecretKind =
  | 'cloudflare_operator'
  | 'site_operator'
  | 'oidc_client'
  | 'github_pull'
  | 'github_write';

/** §4.1 `sites` — K16: the row's `operator_token_sha256` is never on this shape. */
export interface Site {
  id: number;
  slug: string;
  name: string;
  domain: string | null;
  runtime: SiteRuntime;
  target: SiteTarget;
  repo: string | null;
  push_subject: string | null;
  push_audience: string | null;
  home: SiteHome;
  restricted_mode: RestrictedMode;
  db_ref: string | null;
  files_ref: string | null;
  oidc_issuer: string | null;
  oidc_client_ref: string | null;
  provisioned_at: string | null;
  created_at: string;
}

/** §4.1 `projects` — the registry side; the site's projection is separate. */
export interface RegistryProject {
  id: number;
  site_id: number;
  slug: string;
  source_kind: ProjectSourceKind;
  compiler_repo: string | null;
  compiler_path: string | null;
  compiler_commit: string | null;
  compiler_sha256: string | null;
  version: number;
  created_at: string;
}

export interface Source {
  id: number;
  project_id: number;
  kind: string;
  repo: string | null;
  ref: string | null;
  glob: string | null;
  path_prefix: string | null;
  push_subject: string | null;
  push_audience: string | null;
  credential_id: number | null;
  last_ingest_at: string | null;
  last_commit: string | null;
}

export interface Build {
  id: number;
  site_id: number;
  project_id: number | null;
  kind: BuildKind;
  trigger: BuildTrigger;
  state: BuildState;
  generation: number | null;
  source_commit: string | null;
  compiler_commit: string | null;
  compiler_sha256: string | null;
  runner_version: string | null;
  runner: BuildRunner;
  mode: BuildMode;
  log_tail: string | null;
  error_category: string | null;
  receipt_json: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

export interface Deploy {
  id: number;
  site_id: number;
  build_id: number | null;
  kind: DeployKind;
  state: DeployState;
  target: string | null;
  artifact_sha256: string | null;
  version_id: string | null;
  actor_sub: string | null;
  lease_epoch: number | null;
  receipt_json: string | null;
  activated_at: string | null;
  rolled_back_at: string | null;
}

/** §4.1 `secrets` as the store returns it: no ciphertext and no plaintext (L4, K16). */
export interface SecretRow {
  id: number;
  site_id: number | null;
  project_id: number | null;
  kind: RegistrySecretKind;
  name: string;
  key_version: number;
  created_at: string;
  rotated_at: string | null;
  revoked_at: string | null;
}

export interface OperatorRow {
  sub: string;
  name: string;
  perms: readonly RegistryPerm[];
  created_at: string;
}
