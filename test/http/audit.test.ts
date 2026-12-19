import { describe, expect, it } from 'vitest';

import { auditTopRead } from '../../src/plugin/http';
import { listAudit } from '../../src/store/audit';
import { getPage } from '../../src/store/pages';
import { failAuditInserts } from '../archive';
import { operator, readerAt, seed, TOP } from '../store/fixtures';

describe('read audit fails closed on every runtime (K12, O13)', () => {
  it('rejects when the audit insert fails even with a cfContext whose waitUntil records', async () => {
    await seed();
    const page = (await getPage(readerAt(TOP), '/secret'))!;
    const handed: Promise<unknown>[] = [];
    const locals = {
      reader: readerAt(TOP),
      // Deliberately cast: `cfContext` is no longer part of `App.Locals`; a
      // reintroduced background audit would hand its promise to this recorder.
      cfContext: {
        waitUntil(promise: Promise<unknown>) {
          handed.push(promise.catch(() => {}));
        },
        passThroughOnException() {},
      },
    } as unknown as App.Locals;
    const reads = async () =>
      (await listAudit(operator(), 100)).filter((row) => row.action === 'read').length;
    const before = await reads();

    await failAuditInserts(true);
    try {
      // With the old waitUntil branch this resolved and handed the promise over.
      await expect(auditTopRead(locals, 'GET', page)).rejects.toThrow(/test audit failure/);
    } finally {
      await failAuditInserts(false);
    }
    expect(handed).toEqual([]);
    expect(await reads()).toBe(before);

    // No trigger: the read resolves and writes its row inline.
    await auditTopRead(locals, 'GET', page);
    expect(handed).toEqual([]);
    expect(await reads()).toBe(before + 1);
  });
});
