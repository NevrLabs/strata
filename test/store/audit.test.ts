import { describe, expect, it } from 'vitest';

import { auditRead, listAudit } from '../../src/store/audit';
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

  it('audits operator imports with the level change', async () => {
    await seed();

    const rows = await listAudit(admin, 20);
    const imports = rows.filter((row) => row.action === 'operator_import');

    expect(imports.length).toBeGreaterThan(0);
    expect(imports[0].from_level).toBeNull();
    expect(imports[0].to_level).toBeGreaterThanOrEqual(1);
  });
});
