/**
 * R1 — the registry's `projects` store (design v0.8 §4.1, §4.3; L3, L10).
 * `configureProject` bumps `version` (the site projection's
 * `registry_version`) and batches `project_configure` with the change.
 */
import { registryAudit } from './audit';
import { registryDb } from './db';
import {
  RegistryError,
  type Operator,
  type ProjectSourceKind,
  type RegistryProject,
} from './types';

const PROJECT_COLUMNS = `id, site_id, slug, source_kind, compiler_repo, compiler_path,
  compiler_commit, compiler_sha256, version, created_at`;

const isUnique = (error: unknown): boolean =>
  error instanceof Error && /UNIQUE constraint failed/i.test(error.message);

export interface CreateProjectInput {
  site_id: number;
  slug: string;
  source_kind: ProjectSourceKind;
  compiler_repo?: string | null;
  compiler_path?: string | null;
  compiler_commit?: string | null;
  compiler_sha256?: string | null;
}

export async function createProject(operator: Operator, input: CreateProjectInput): Promise<RegistryProject> {
  const db = registryDb();
  const insert = db
    .prepare(
      `INSERT INTO projects (site_id, slug, source_kind, compiler_repo, compiler_path,
         compiler_commit, compiler_sha256)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       RETURNING ${PROJECT_COLUMNS}`,
    )
    .bind(
      input.site_id,
      input.slug,
      input.source_kind,
      input.compiler_repo ?? null,
      input.compiler_path ?? null,
      input.compiler_commit ?? null,
      input.compiler_sha256 ?? null,
    );
  const audit = registryAudit(db, {
    actor_sub: operator.sub,
    site_id: input.site_id,
    action: 'project_create',
    status: 'ok',
    detail_json: { site_id: input.site_id, slug: input.slug, source_kind: input.source_kind },
  });
  try {
    const results = await db.batch<RegistryProject>([insert, audit]);
    return results[0].results[0];
  } catch (error) {
    if (isUnique(error)) {
      throw new RegistryError(409, `project slug ${JSON.stringify(input.slug)} already exists on the site`);
    }
    throw error;
  }
}

export interface ProjectPatch {
  source_kind?: ProjectSourceKind;
  compiler_repo?: string | null;
  compiler_path?: string | null;
  compiler_commit?: string | null;
  compiler_sha256?: string | null;
}

export async function configureProject(
  operator: Operator,
  id: number,
  patch: ProjectPatch,
): Promise<RegistryProject> {
  const sets: string[] = ['version = version + 1'];
  const values: unknown[] = [];
  for (const field of [
    'source_kind',
    'compiler_repo',
    'compiler_path',
    'compiler_commit',
    'compiler_sha256',
  ] as const) {
    if (patch[field] !== undefined) {
      sets.push(`${field} = ?`);
      values.push(patch[field]);
    }
  }
  const db = registryDb();
  const current = await getProject(operator, id);
  if (!current) throw new RegistryError(404, `project ${id} not found`);
  const update = db.prepare(`UPDATE projects SET ${sets.join(', ')} WHERE id = ?`).bind(...values, id);
  const audit = registryAudit(db, {
    actor_sub: operator.sub,
    site_id: current.site_id,
    action: 'project_configure',
    status: 'ok',
    detail_json: { project_id: id, slug: current.slug, ...patch },
  });
  await db.batch([update, audit]);
  const project = await getProject(operator, id);
  if (!project) throw new RegistryError(404, `project ${id} not found`);
  return project;
}

export async function getProject(operator: Operator, id: number): Promise<RegistryProject | null> {
  return registryDb()
    .prepare(`SELECT ${PROJECT_COLUMNS} FROM projects WHERE id = ?`)
    .bind(id)
    .first<RegistryProject>();
}

export async function listProjects(operator: Operator, siteId: number): Promise<RegistryProject[]> {
  const { results } = await registryDb()
    .prepare(`SELECT ${PROJECT_COLUMNS} FROM projects WHERE site_id = ? ORDER BY id`)
    .bind(siteId)
    .all<RegistryProject>();
  return results;
}
