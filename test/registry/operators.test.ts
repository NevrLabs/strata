/**
 * R2 — L5/D6: `seedOperators`. Each sub is inserted once with all three
 * permissions and its `operator_create` audit row is written only when the
 * insert created the row; a second seed writes nothing.
 */
import { describe, expect, it } from 'vitest';

import { getOperator, insertOperator, listOperators, seedOperators } from '../../src/store/registry/operators';
import { systemActor } from '../../src/store/registry/types';
import { admin, rows } from './helpers';

const createAudits = () =>
  rows<{ actor_sub: string | null; detail_json: string | null }>(
    `SELECT actor_sub, detail_json FROM registry_audit WHERE action = 'operator_create' ORDER BY id`,
  );

describe('seedOperators (L5, D6)', () => {
  it('inserts the operator once with all three permissions and audits operator_create once', async () => {
    const before = (await createAudits()).length;
    expect(await seedOperators(systemActor, ['op-seed-once'])).toBe(1);
    const row = await getOperator(admin, 'op-seed-once');
    expect(row).toMatchObject({ sub: 'op-seed-once', name: 'op-seed-once' });
    expect([...(row?.perms ?? [])].sort()).toEqual(['build:run', 'site:admin', 'site:create']);
    const audits = await createAudits();
    expect(audits.length).toBe(before + 1);
    expect(audits[audits.length - 1].detail_json ?? '').toContain('op-seed-once');
    // Seeded by the process: `systemActor` has no sub (L14's actor, recorded as given).
    expect(audits[audits.length - 1].actor_sub).toBeNull();
  });

  it('a second seed writes nothing', async () => {
    expect(await seedOperators(systemActor, ['op-seed-twice'])).toBe(1);
    const audits = (await createAudits()).length;
    expect(await seedOperators(systemActor, ['op-seed-twice'])).toBe(0);
    expect((await createAudits()).length).toBe(audits);
    const stored = await rows<{ sub: string }>(`SELECT sub FROM operators WHERE sub = 'op-seed-twice'`);
    expect(stored).toHaveLength(1);
  });

  it('trims, de-duplicates and ignores empty subs; an empty list writes nothing', async () => {
    const audits = (await createAudits()).length;
    expect(await seedOperators(systemActor, [])).toBe(0);
    expect(await seedOperators(systemActor, ['', '  '])).toBe(0);
    expect((await createAudits()).length).toBe(audits);
    expect(await seedOperators(systemActor, [' op-seed-trim ', 'op-seed-trim'])).toBe(1);
    const listed = (await listOperators(admin)).map((row) => row.sub);
    expect(listed.filter((sub) => sub === 'op-seed-trim')).toHaveLength(1);
  });

  it('an existing operator row is never widened: the seed finds the row and keeps its narrower permissions', async () => {
    const inserted = await insertOperator(admin, { sub: 'op-pre-existing', name: 'Narrow', perms: ['build:run'] });
    expect(inserted.perms).toEqual(['build:run']);
    expect(await seedOperators(systemActor, ['op-pre-existing'])).toBe(0);
    const row = await getOperator(admin, 'op-pre-existing');
    expect(row?.perms).toEqual(['build:run']);
    expect(row?.name).toBe('Narrow');
  });
});
