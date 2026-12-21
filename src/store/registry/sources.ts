/**
 * R1 — the registry's `sources` store (design v0.8 §4.1). One source per
 * project in v0.8; the registry mirrors what the dashboard shows.
 */
import { registryDb } from './db';
import { RegistryError, type Operator, type Source } from './types';

const SOURCE_COLUMNS = `id, project_id, kind, repo, ref, glob, path_prefix, push_subject,
  push_audience, credential_id, last_ingest_at, last_commit`;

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
  const insert = registryDb()
    .prepare(
      `INSERT INTO sources (project_id, kind, repo, ref, glob, path_prefix, push_subject,
         push_audience, credential_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       RETURNING ${SOURCE_COLUMNS}`,
    )
    .bind(
      input.project_id,
      input.kind,
      input.repo ?? null,
      input.ref ?? null,
      input.glob ?? null,
      input.path_prefix ?? null,
      input.push_subject ?? null,
      input.push_audience ?? null,
      input.credential_id ?? null,
    );
  const results = await registryDb().batch<Source>([insert]);
  return results[0].results[0];
}

export interface SourcePatch {
  last_ingest_at?: string | null;
  last_commit?: string | null;
  credential_id?: number | null;
}

export async function updateSource(operator: Operator, id: number, patch: SourcePatch): Promise<Source> {
  const sets: string[] = [];
  const values: unknown[] = [];
  for (const field of ['last_ingest_at', 'last_commit', 'credential_id'] as const) {
    if (patch[field] !== undefined) {
      sets.push(`${field} = ?`);
      values.push(patch[field]);
    }
  }
  if (sets.length === 0) throw new RegistryError(400, 'no source fields to update');
  const db = registryDb();
  const result = await db
    .prepare(`UPDATE sources SET ${sets.join(', ')} WHERE id = ?`)
    .bind(...values, id)
    .run();
  if (result.meta.changes !== 1) throw new RegistryError(404, `source ${id} not found`);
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
