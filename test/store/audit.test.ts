import { describe, expect, it } from 'vitest';

import { audit, auditRead, listAudit } from '../../src/store/audit';
import { getPage } from '../../src/store/pages';
import { anonymousReader } from '../../src/store/types';
import { operator, readerAt, seed, TOP } from './fixtures';

const admin = operator();

describe('read audit (K12)', () => {
  it('writes one row per top-level view and none for a lower level', async () => {
    await seed();

    const secret = await getPage(readerAt(TOP), '/secret');
    const lower = await getPage(readerAt(2), '/internal');

    await auditRead(readerAt(TOP), secret!, TOP);
    expect(auditRead(readerAt(2), lower!, TOP)).toBeUndefined();

    const rows = await listAudit(admin);
    const reads = rows.filter((row) => row.action === 'read');

    expect(reads).toHaveLength(1);
    expect(reads[0]).toMatchObject({ page_id: secret!.id, to_level: TOP, actor_sub: 'reader' });
  });

  it('keeps the audit log closed to readers without space:manage', async () => {
    await seed();
    expect(await listAudit(anonymousReader)).toEqual([]);
  });

  it('shows a manager with limited clearance only the rows they may see (K2)', async () => {
    await seed();
    const secret = await getPage(readerAt(TOP), '/secret');
    await auditRead(readerAt(TOP), secret!, TOP);
    // A system event names no page.
    await audit(operator(2), { action: 'settings_change', detail: { setting: 'site_title' } });

    const manager = operator(2);
    const rows = await listAudit(manager, 100);
    const hidden = new Set<number>();
    for (const path of ['/secret', '/secret/deeper']) hidden.add((await getPage(admin, path))!.id);

    expect(rows.length).toBeGreaterThan(0);
    // No row names a page above the clearance, and none carries a level above it.
    expect(rows.some((row) => row.page_id !== null && hidden.has(row.page_id))).toBe(false);
    expect(rows.some((row) => (row.from_level ?? 0) > 2 || (row.to_level ?? 0) > 2)).toBe(false);
    // What the manager may see is still there, system events included.
    expect(rows.some((row) => row.page_id !== null && !hidden.has(row.page_id))).toBe(true);
    expect(rows.some((row) => row.page_id === null && row.action === 'settings_change')).toBe(true);

    // A full clearance still reads the whole trail.
    const all = await listAudit(admin, 100);
    expect(all.length).toBeGreaterThan(rows.length);
    expect(all.some((row) => row.page_id !== null && hidden.has(row.page_id))).toBe(true);
  });

  it('audits operator imports with the level change', async () => {
    await seed();

    const rows = await listAudit(admin, 20);
    const imports = rows.filter((row) => row.action === 'operator_import');

    expect(imports.length).toBeGreaterThan(0);
    expect(imports[0].from_level).toBeNull();
    expect(imports[0].to_level).toBeGreaterThanOrEqual(1);
  });
});
