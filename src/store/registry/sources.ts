/**
 * R1 — the registry's `sources` store (design v0.8 §4.1). One source per
 * project in v0.8; the registry mirrors what the dashboard shows. Each write
 * batches its audit row; a credential link must name an active `github_pull`
 * secret of the source project's site, checked in the same batch.
 */
import { registryAudit } from './audit';
import { registryDb } from './db';
import { RegistryError, translateConflict, type Operator, type Source } from './types';

const SOURCE_COLUMNS = `id, project_id, kind, repo, ref, glob, path_prefix, push_subject,
  push_audience, credential_id, last_ingest_at, last_commit`;

const CREDENTIAL_EXISTS = `EXISTS (
  SELECT 1 FROM secrets s
  JOIN projects p ON p.id = ?
  WHERE s.id = ? AND s.kind = 'github_pull' AND s.revoked_at IS NULL AND s.site_id = p.site_id
)`;

export interface CreateSourceInput {
  project_id: number;
  kind: string;
  repo?: string | null;
  ref?: string | null;
  glob?: string | null;
  path_prefix?: string | null;
  push_subject?: string | null;
  push_audience?: string | null;
  credential_id?: number | null;
}

export async function createSource(operator: Operator, input: CreateSourceInput): Promise<Source> {
  const db = registryDb();
  const credentialId = input.credential_id ?? null;
  const repo = input.repo ?? null;
  const ref = input.ref ?? null;
  const audit = db
    .prepare(
      `INSERT INTO registry_audit (actor_sub, site_id, action, status, detail_json)
       SELECT ?, (SELECT site_id FROM projects WHERE id = ?), 'source_create', 'ok', ?
       WHERE ? IS NULL OR ${CREDENTIAL_EXISTS}`,
    )
    .bind(
      operator.sub,
      input.project_id,
      JSON.stringify({ project_id: input.project_id, kind: input.kind, repo, ref }),
      credentialId,
      input.project_id,
      credentialId,
    );
  const insert = db
    .prepare(
      `INSERT INTO sources (project_id, kind, repo, ref, glob, path_prefix, push_subject,
         push_audience, credential_id)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?
       WHERE ? IS NULL OR ${CREDENTIAL_EXISTS}
       RETURNING ${SOURCE_COLUMNS}`,
    )
    .bind(
      input.project_id,
      input.kind,
      repo,
      ref,
      input.glob ?? null,
      input.path_prefix ?? null,
      input.push_subject ?? null,
      input.push_audience ?? null,
      credentialId,
      credentialId,
      input.project_id,
      credentialId,
    );
  try {
    const results = await db.batch<Source>([audit, insert]);
    const source = results[1].results[0];
    if (!source) {
      throw new RegistryError(
        409,
        `credential ${credentialId} is not an active github_pull secret of the project's site`,
      );
    }
    return source;
  } catch (error) {
    if (error instanceof RegistryError) throw error;
    return translateConflict(error, `project ${input.project_id} already has a source`);
  }
}

export interface SourcePatch {
  last_ingest_at?: string | null;
  last_commit?: string | null;
  credential_id?: number | null;
}

export async function updateSource(operator: Operator, id: number, patch: SourcePatch): Promise<Source> {
  const sets: string[] = [];
  const values: unknown[] = [];
  const changedKeys: string[] = [];
  for (const field of ['last_ingest_at', 'last_commit', 'credential_id'] as const) {
    if (patch[field] !== undefined) {
      sets.push(`${field} = ?`);
      values.push(patch[field]);
      changedKeys.push(field);
    }
  }
  if (sets.length === 0) throw new RegistryError(400, 'no source fields to update');
  const db = registryDb();
  const current = await getSource(operator, id);
  if (!current) throw new RegistryError(404, `source ${id} not found`);
  const credentialId = patch.credential_id ?? null;
  const credentialRequired = patch.credential_id !== undefined && patch.credential_id !== null;
  const audit = db
    .prepare(
      `INSERT INTO registry_audit (actor_sub, site_id, action, status, detail_json)
       SELECT ?, (SELECT site_id FROM projects WHERE id = ?), 'source_update', 'ok', ?
       WHERE EXISTS (SELECT 1 FROM sources WHERE id = ?)
         AND (? = 0 OR ${CREDENTIAL_EXISTS})`,
    )
    .bind(
      operator.sub,
      current.project_id,
      JSON.stringify({ project_id: current.project_id, keys: changedKeys }),
      id,
      credentialRequired ? 1 : 0,
      current.project_id,
      credentialId,
    );
  const guard = credentialRequired
    ? ` AND EXISTS (SELECT 1 FROM secrets s JOIN projects p ON p.id = ? WHERE s.id = ? AND s.kind = 'github_pull' AND s.revoked_at IS NULL AND s.site_id = p.site_id)`
    : '';
  const update = db
    .prepare(`UPDATE sources SET ${sets.join(', ')} WHERE id = ?${guard}`)
    .bind(...values, id, ...(credentialRequired ? [current.project_id, credentialId] : []));
  const results = await db.batch([audit, update]);
  if (results[1].meta.changes !== 1) {
    throw new RegistryError(
      409,
      `credential ${credentialId} is not an active github_pull secret of the project's site`,
    );
  }
  const source = await getSource(operator, id);
  if (!source) throw new RegistryError(404, `source ${id} not found`);
  return source;
}

export async function getSource(operator: Operator, id: number): Promise<Source | null> {
  return registryDb()
    .prepare(`SELECT ${SOURCE_COLUMNS} FROM sources WHERE id = ?`)
    .bind(id)
    .first<Source>();
}

export async function listSources(operator: Operator, projectId: number): Promise<Source[]> {
  const { results } = await registryDb()
    .prepare(`SELECT ${SOURCE_COLUMNS} FROM sources WHERE project_id = ? ORDER BY id`)
    .bind(projectId)
    .all<Source>();
  return results;
}
