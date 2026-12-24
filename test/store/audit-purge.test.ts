/**
 * N3 — the tick's audit-retention step (design v0.8 §6.3, L6; §4.2's `maintenance` window,
 * §4.3's `audit_purge`; K12). Runs under vitest's D1 and, through the Bun preload, the facade.
 */
import { describe, expect, it } from 'vitest';

import { tick } from '../../src/sync/tick';
import { audit, listAudit, parseRetentionDays, purgeAudit } from '../../src/store/audit';
import { ageAuditRows, emptyMaintenance, exec, failAuditInserts, firstRow, restoreMaintenance } from '../archive';
import { operator } from './fixtures';
import { fakeRegistry, rejection } from '../sync/fake-registry';

/** Long before any window a test sets. */
const OLD = '2000-01-01 00:00:00';

const count = async (action?: string): Promise<number> =>
  (
    await firstRow<{ n: number }>(
      action === undefined ? 'SELECT count(*) AS n FROM audit' : 'SELECT count(*) AS n FROM audit WHERE action = ?',
      ...(action === undefined ? [] : [action]),
    )
  )!.n;

const window = async (): Promise<number | null> => (await firstRow<{ purging: number }>('SELECT purging FROM maintenance'))?.purging ?? null;

describe('N3 — the audit retention step (L6)', () => {
  it('n3-audit-purge-unset-no-delete: with AUDIT_RETENTION_DAYS unset the tick deletes nothing and writes no audit_purge row', async () => {
    await audit(operator(), { action: 'old-row' });
    await audit(operator(), { action: 'old-row' });
    await ageAuditRows('old-row', OLD);
    const before = await count();
    const fake = fakeRegistry();

    const report = await tick({ registry: fake.registry, retentionDays: parseRetentionDays(undefined), fetchImpl: fake.fetch });

    expect(report.lease).toBe('taken');
    expect(report.retention).toBeNull();
    expect(await count()).toBe(before);
    expect(await count('old-row')).toBe(2);
    expect(await count('audit_purge')).toBe(0);
    expect(await window()).toBe(0);
    // The lease is taken and released all the same: the tick itself ran.
    expect(fake.state.released).toBe(1);

    // Unset, empty, zero, negative and anything but a whole number of days all mean "kept".
    for (const raw of [undefined, '', '  ', '0', '-3', 'soon', '1.5']) expect(parseRetentionDays(raw)).toBeNull();
    expect(parseRetentionDays('30')).toBe(30);
  });

  it('n3-audit-purge-window: set, only rows older than the window go, and the audit_purge row names them', async () => {
    await audit(operator(), { action: 'purge-old' });
    await audit(operator(), { action: 'purge-old' });
    await ageAuditRows('purge-old', OLD);
    await audit(operator(), { action: 'purge-recent' });
    // Every aged row in the file (an earlier case leaves two), and nothing else, is what goes.
    const aged = (await firstRow<{ n: number }>(`SELECT count(*) AS n FROM audit WHERE action IN ('old-row', 'purge-old')`))!.n;
    const before = await count();
    const purges = await count('audit_purge');

    const result = await purgeAudit(30);

    expect(result.deleted).toBe(aged);
    expect(result.cutoff).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    // The aged rows gone, one written: the run's own record.
    expect(await count()).toBe(before - aged + 1);
    expect(await count('purge-old')).toBe(0);
    expect(await count('purge-recent')).toBe(1);
    const row = (await listAudit(operator(), 50)).find((entry) => entry.action === 'audit_purge');
    expect(row).toMatchObject({ actor_sub: 'system', project_id: null, page_id: null, revision_id: null });
    expect(JSON.parse(row!.detail_json ?? 'null')).toEqual({ days: 30, cutoff: result.cutoff, deleted: aged });
    // The window is closed again.
    expect(await window()).toBe(0);

    // A run that finds nothing still records itself.
    const again = await purgeAudit(30);
    expect(again.deleted).toBe(0);
    expect(await count('audit_purge')).toBe(purges + 2);
  });

  it('n3-audit-purge-window-refused: a delete outside the window is refused by the trigger, with the row closed and with the maintenance table empty', async () => {
    await audit(operator(), { action: 'keep-row' });
    const closed = await rejection(exec('DELETE FROM audit'));
    expect(closed.message).toMatch(/append-only/i);

    await emptyMaintenance();
    const purges = await count('audit_purge');
    try {
      await audit(operator(), { action: 'keep-row' });
      // Aged, so the purge's delete reaches a row and the trigger has a row to refuse.
      await ageAuditRows('keep-row', OLD);
      const kept = await count('keep-row');
      const noRow = await rejection(purgeAudit(30));
      expect(noRow.message).toMatch(/append-only/i);
      expect(await count('keep-row')).toBe(kept);
      expect(await count('audit_purge')).toBe(purges);
    } finally {
      await restoreMaintenance();
    }
    expect(await window()).toBe(0);
  });

  it('n3-audit-purge-row-fails-closed: a failed audit_purge insert rolls the purge back — nothing deleted, the window closed', async () => {
    await audit(operator(), { action: 'purge-old' });
    await ageAuditRows('purge-old', OLD);
    const before = await count();
    const purges = await count('audit_purge');
    await failAuditInserts(true);
    try {
      await rejection(purgeAudit(30));
    } finally {
      await failAuditInserts(false);
    }
    expect(await count()).toBe(before);
    expect(await count('purge-old')).toBe(1);
    expect(await count('audit_purge')).toBe(purges);
    expect(await window()).toBe(0);

    // A tick under a failing audit does not lose the rows either — and, the retention needing no
    // lease and no host call (L6), it calls nowhere: the tick ends at the purge.
    const fake = fakeRegistry();
    await failAuditInserts(true);
    try {
      await rejection(tick({ registry: fake.registry, retentionDays: 30, fetchImpl: fake.fetch }));
    } finally {
      await failAuditInserts(false);
    }
    expect(await count('purge-old')).toBe(1);
    expect(fake.calls).toHaveLength(0);
  });
});
