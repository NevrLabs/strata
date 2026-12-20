import { describe, expect, it } from 'vitest';

import { audit, auditRead, listAudit } from '../../src/store/audit';
import { importPages } from '../../src/store/import';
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

  it('a page-linked row carries its page’s project when the caller names none; a site event keeps NULL (§4.3)', async () => {
    await seed();
    const page = (await getPage(admin, '/public'))!;
    await audit(admin, { action: 'read', pageId: page.id });
    await audit(admin, { action: 'sync_source_create', detail: { repo: 'solo' } });

    const rows = await listAudit(admin, 100);
    const reads = rows.filter((row) => row.action === 'read' && row.page_id === page.id);
    expect(reads.length).toBeGreaterThan(0);
    expect(reads.every((row) => row.project_id === page.project_id)).toBe(true);
    expect(rows.find((row) => row.detail_json === '{"repo":"solo"}')).toMatchObject({ project_id: null, page_id: null });
  });

  it('shows a manager with limited clearance only the rows they may see (K2)', async () => {
    await seed();
    const secret = await getPage(readerAt(TOP), '/secret');
    await auditRead(readerAt(TOP), secret!, TOP);
    // A page imported at 1, then 4, then 2. Its head is visible to a level-2
    // manager, but two of its rows pass through a level they may not see.
    const step = (level: number, body: string) => [{ path: '/ladder', title: 'Ladder', level, body_md: body }];
    await importPages(admin, step(1, 'one'));
    await importPages(admin, step(4, 'two'));
    await importPages(admin, step(2, 'three'));
    // A page published at 4 whose head was lowered to 2 in a draft. It is still
    // not readable at level 2, so none of its rows are, even one that carries
    // no level of its own (R-P8 m2).
    await importPages(admin, [{ path: '/lowered', title: 'Lowered', level: 4, body_md: 'four' }]);
    await importPages(admin, [{ path: '/lowered', title: 'Lowered', level: 2, body_md: 'draft', draft: true }]);
    const lowered = (await getPage(admin, '/lowered'))!;
    await audit(admin, { action: 'save', pageId: lowered.id, detail: { note: 'draft' } });
    // A system event names no page: a sync source created, as the operator route writes it.
    await audit(operator(2), { action: 'sync_source_create', detail: { repo: 'acme', path_prefix: 'docs/' } });

    const manager = operator(2);
    const rows = await listAudit(manager, 100);
    const hidden = new Set<number>();
    for (const path of ['/secret', '/secret/deeper', '/lowered']) hidden.add((await getPage(admin, path))!.id);
    const ladderPage = (await getPage(admin, '/ladder'))!.id;

    expect(rows.length).toBeGreaterThan(0);
    // No row names a page above the clearance, and none carries a level above it.
    expect(rows.some((row) => row.page_id !== null && hidden.has(row.page_id))).toBe(false);
    expect(rows.some((row) => (row.from_level ?? 0) > 2 || (row.to_level ?? 0) > 2)).toBe(false);
    // The ladder page is visible, so exactly its first import is.
    expect(rows.filter((row) => row.page_id === ladderPage).map((row) => row.to_level)).toEqual([1]);
    // What the manager may see is still there, system events included.
    expect(rows.some((row) => row.page_id !== null && !hidden.has(row.page_id) && row.page_id !== ladderPage)).toBe(true);
    expect(rows.some((row) => row.page_id === null && row.action === 'sync_source_create')).toBe(true);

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
