/**
 * R1 — the registry's `operators` store (design v0.8 §4.1, L5).
 * `perms_json` is parsed to `RegistryPerm[]`; an unknown permission string is
 * refused at the boundary. Seeding the first operator is R2's.
 */
import { registryAudit } from './audit';
import { registryDb } from './db';
import {
  RegistryError,
  translateConflict,
  type Operator,
  type OperatorRow,
  type RegistryPerm,
} from './types';

const PERMS: readonly RegistryPerm[] = ['site:create', 'site:admin', 'build:run'];

function parsePerms(json: string): RegistryPerm[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new RegistryError(400, 'operators.perms_json is not valid JSON');
  }
  if (!Array.isArray(parsed)) throw new RegistryError(400, 'operators.perms_json must be an array');
  return parsed.map((value) => {
    if (typeof value !== 'string' || !PERMS.includes(value as RegistryPerm)) {
      throw new RegistryError(400, `unknown registry permission ${JSON.stringify(value)}`);
    }
    return value as RegistryPerm;
  });
}

interface RawOperator {
  sub: string;
  name: string;
  perms_json: string;
  created_at: string;
}

const parseRow = (row: RawOperator): OperatorRow => ({
  sub: row.sub,
  name: row.name,
  perms: parsePerms(row.perms_json),
  created_at: row.created_at,
});

export interface InsertOperatorInput {
  sub: string;
  name: string;
  perms: readonly RegistryPerm[];
}

export async function insertOperator(operator: Operator, input: InsertOperatorInput): Promise<OperatorRow> {
  for (const perm of input.perms) {
    if (!PERMS.includes(perm)) {
      throw new RegistryError(400, `unknown registry permission ${JSON.stringify(perm)}`);
    }
  }
  const permsJson = JSON.stringify(input.perms);
  const db = registryDb();
  const insert = db
    .prepare(`INSERT INTO operators (sub, name, perms_json) VALUES (?, ?, ?)`)
    .bind(input.sub, input.name, permsJson);
  const audit = registryAudit(db, operator, {
    action: 'operator_create',
    status: 'ok',
    detail_json: { sub: input.sub, perms: input.perms },
  });
  try {
    await db.batch([insert, audit]);
  } catch (error) {
    return translateConflict(error, `operator ${JSON.stringify(input.sub)} already exists`);
  }
  const row = await getOperator(operator, input.sub);
  if (!row) throw new RegistryError(500, `operator ${input.sub} missing after insert`);
  return row;
}

export async function getOperator(operator: Operator, sub: string): Promise<OperatorRow | null> {
  const row = await registryDb()
    .prepare(`SELECT sub, name, perms_json, created_at FROM operators WHERE sub = ?`)
    .bind(sub)
    .first<RawOperator>();
  return row ? parseRow(row) : null;
}

export async function listOperators(_operator: Operator): Promise<OperatorRow[]> {
  const { results } = await registryDb()
    .prepare(`SELECT sub, name, perms_json, created_at FROM operators ORDER BY sub`)
    .all<RawOperator>();
  return results.map(parseRow);
}
