/**
 * R1 — K20's registry half (design v0.8 §4.1): `site_lease` is a
 * compare-and-set with a fencing epoch, one row per site (O17). A live lease
 * is not taken; a stale epoch changes nothing and answers 409; a live lease
 * on one site does not delay another site.
 */
import { describe, expect, it } from 'vitest';

import {
  finishDeploy,
  listDeployWithdrawals,
  recordDeploySwitching,
  releaseLease,
  renewLease,
  takeLease,
} from '../../src/store/registry/deploys';
import { createSite } from '../../src/store/registry/sites';
import { RegistryError, type Operator } from '../../src/store/registry/types';
import { admin, beforeNextBatch, execute, failure, one, rows } from './helpers';

interface LeaseSnapshot {
  holder: string;
  epoch: number;
  expires_at: number;
}

async function leaseRow(siteId: number): Promise<LeaseSnapshot> {
  const row = await one<LeaseSnapshot>(
    `SELECT holder, epoch, expires_at FROM site_lease WHERE site_id = ?`,
    siteId,
  );
  if (!row) throw new Error('site_lease row missing');
  return row;
}

async function resetLease(): Promise<void> {
  await execute(`DELETE FROM site_lease`);
}

/** One site is enough for the compare-and-set tests below; `beforeAll` is not the Bun preload's mock. */
let sharedSite: Promise<number> | undefined;
function leaseSite(): Promise<number> {
  sharedSite ??= createSite(admin, { slug: 'lease-site', name: 'Lease site', runtime: 'bun' }).then(
    (site) => site.id,
  );
  return sharedSite;
}

/**
 * F3: `finishDeploy` gains the caller's holder (the fence); the cast keeps the
 * probe compiling against the pre-fix signature, which ignored the holder.
 */
type FencedFinish = (
  operator: Operator,
  id: number,
  epoch: number,
  state: 'active' | 'failed',
  holder: string,
  receipt?: string | null,
) => Promise<void>;
const finishWithHolder = finishDeploy as unknown as FencedFinish;

describe('site_lease compare-and-set and fencing epoch (K20)', () => {
  it('refuses a second take while the lease is live, then takes it after the TTL with epoch + 1', async () => {
    await resetLease();
    const siteId = await leaseSite();
    const first = await takeLease(admin, siteId, 'holder-a', 900);
    expect(first.epoch).toBe(1);

    const error = await failure(takeLease(admin, siteId, 'holder-b', 900));
    expect(error).toBeInstanceOf(RegistryError);
    expect((error as RegistryError).status).toBe(409);
    const live = await leaseRow(siteId);
    expect(live.holder).toBe('holder-a');
    expect(live.epoch).toBe(1);

    await execute(`UPDATE site_lease SET expires_at = 0 WHERE site_id = ?`, siteId);
    const second = await takeLease(admin, siteId, 'holder-b', 900);
    expect(second.epoch).toBe(2);
    const taken = await leaseRow(siteId);
    expect(taken.holder).toBe('holder-b');
    expect(taken.epoch).toBe(2);
    expect(second.expires_at).toBe(taken.expires_at);
  });

  it('renewLease with a previous epoch is refused and leaves expires_at unchanged', async () => {
    await resetLease();
    const siteId = await leaseSite();
    const taken = await takeLease(admin, siteId, 'holder-a', 900);
    const before = await leaseRow(siteId);

    const stale = await failure(renewLease(admin, siteId, 'holder-a', taken.epoch - 1, 900));
    expect(stale).toBeInstanceOf(RegistryError);
    expect((stale as RegistryError).status).toBe(409);
    const afterStale = await leaseRow(siteId);
    expect(afterStale.expires_at).toBe(before.expires_at);

    const renewed = await renewLease(admin, siteId, 'holder-a', taken.epoch, 1800);
    expect(renewed.epoch).toBe(taken.epoch);
    expect((await leaseRow(siteId)).expires_at).toBe(renewed.expires_at);
  });

  it('releaseLease expires the lease and the next take increments the epoch again', async () => {
    await resetLease();
    const siteId = await leaseSite();
    const first = await takeLease(admin, siteId, 'holder-a', 900);
    expect(first.epoch).toBe(1);

    const staleRelease = await failure(releaseLease(admin, siteId, 'holder-b', first.epoch));
    expect((staleRelease as RegistryError).status).toBe(409);

    await releaseLease(admin, siteId, 'holder-a', first.epoch);
    const second = await takeLease(admin, siteId, 'holder-b', 900);
    expect(second.epoch).toBe(2);
    expect((await leaseRow(siteId)).holder).toBe('holder-b');
    expect((await leaseRow(siteId)).epoch).toBe(second.epoch);
  });

  it('F2: renewLease refuses a released lease and an expired lease, leaving the row unchanged', async () => {
    await resetLease();
    const siteId = await leaseSite();
    const first = await takeLease(admin, siteId, 'holder-a', 900);
    await releaseLease(admin, siteId, 'holder-a', first.epoch);
    const released = await leaseRow(siteId);
    const releasedRenew = await failure(renewLease(admin, siteId, 'holder-a', first.epoch, 900));
    expect(releasedRenew).toBeInstanceOf(RegistryError);
    expect((releasedRenew as RegistryError).status).toBe(409);
    expect(await leaseRow(siteId)).toEqual(released);

    await resetLease();
    const taken = await takeLease(admin, siteId, 'holder-b', 900);
    const past = Math.floor(Date.now() / 1000) - 60;
    await execute(`UPDATE site_lease SET expires_at = ? WHERE site_id = ?`, past, siteId);
    const expiredRow = await leaseRow(siteId);
    const expiredRenew = await failure(renewLease(admin, siteId, 'holder-b', taken.epoch, 900));
    expect(expiredRenew).toBeInstanceOf(RegistryError);
    expect((expiredRenew as RegistryError).status).toBe(409);
    expect(await leaseRow(siteId)).toEqual(expiredRow);
  });

  it('finishDeploy with a stale epoch is refused and leaves the row unchanged', async () => {
    await resetLease();
    await execute(`DELETE FROM deploys`);
    const siteId = await leaseSite();
    const lease = await takeLease(admin, siteId, 'holder-a', 900);
    const deployInput = {
      site_id: siteId,
      lease_epoch: lease.epoch,
      holder: 'holder-a',
      target: 'bun',
    };
    const deploy = await recordDeploySwitching(admin, deployInput);
    expect(deploy.state).toBe('switching');
    expect(deploy.lease_epoch).toBe(lease.epoch);

    const stale = await failure(finishWithHolder(admin, deploy.id, lease.epoch + 1, 'active', 'holder-a'));
    expect(stale).toBeInstanceOf(RegistryError);
    expect((stale as RegistryError).status).toBe(409);
    const unchanged = await one<{ state: string; activated_at: string | null }>(
      `SELECT state, activated_at FROM deploys WHERE id = ?`,
      deploy.id,
    );
    expect(unchanged).toEqual({ state: 'switching', activated_at: null });

    await finishWithHolder(admin, deploy.id, lease.epoch, 'active', 'holder-a', '{"version_id":"v1"}');
    const finished = await one<{ state: string; activated_at: string | null; receipt_json: string | null }>(
      `SELECT state, activated_at, receipt_json FROM deploys WHERE id = ?`,
      deploy.id,
    );
    expect(finished?.state).toBe('active');
    expect(finished?.activated_at).not.toBeNull();
    expect(finished?.receipt_json).toBe('{"version_id":"v1"}');
  });

  it('F3: a stale or released holder cannot record or finish a deploy', async () => {
    await resetLease();
    await execute(`DELETE FROM deploys`);
    const siteId = await leaseSite();
    const a = await takeLease(admin, siteId, 'holder-a', 900);
    expect(a.epoch).toBe(1);
    const aInput = { site_id: siteId, lease_epoch: a.epoch, holder: 'holder-a', target: 'bun' };
    const deploy = await recordDeploySwitching(admin, aInput);
    expect(deploy.state).toBe('switching');

    // The right epoch with the wrong holder: the fence names the holder too.
    const wrongHolder = await failure(recordDeploySwitching(admin, { ...aInput, holder: 'holder-b' }));
    expect(wrongHolder).toBeInstanceOf(RegistryError);
    expect((wrongHolder as RegistryError).status).toBe(409);
    expect(await rows(`SELECT id FROM deploys WHERE site_id = ?`, siteId)).toHaveLength(1);

    // A's lease expires by the clock; B takes epoch 2.
    await execute(`UPDATE site_lease SET expires_at = ? WHERE site_id = ?`, Math.floor(Date.now() / 1000) - 5, siteId);
    const b = await takeLease(admin, siteId, 'holder-b', 900);
    expect(b.epoch).toBe(2);

    const before = (await rows<{ n: number }>(`SELECT count(*) AS n FROM deploys WHERE site_id = ?`, siteId))[0].n;
    const staleInput = { ...aInput, lease_epoch: a.epoch };
    const staleRecord = await failure(recordDeploySwitching(admin, staleInput));
    expect(staleRecord).toBeInstanceOf(RegistryError);
    expect((staleRecord as RegistryError).status).toBe(409);
    const afterRecord = (await rows<{ n: number }>(`SELECT count(*) AS n FROM deploys WHERE site_id = ?`, siteId))[0].n;
    expect(afterRecord).toBe(before);

    const staleFinish = await failure(finishWithHolder(admin, deploy.id, a.epoch, 'active', 'holder-a'));
    expect(staleFinish).toBeInstanceOf(RegistryError);
    expect((staleFinish as RegistryError).status).toBe(409);
    const unchanged = await one<{ state: string; activated_at: string | null }>(
      `SELECT state, activated_at FROM deploys WHERE id = ?`,
      deploy.id,
    );
    expect(unchanged).toEqual({ state: 'switching', activated_at: null });

    // The release case: an expired-by-release lease is nobody's authority.
    await resetLease();
    const c = await takeLease(admin, siteId, 'holder-c', 900);
    await releaseLease(admin, siteId, 'holder-c', c.epoch);
    const releasedInput = { site_id: siteId, lease_epoch: c.epoch, holder: 'holder-c', target: 'bun' };
    const releasedRecord = await failure(recordDeploySwitching(admin, releasedInput));
    expect(releasedRecord).toBeInstanceOf(RegistryError);
    expect((releasedRecord as RegistryError).status).toBe(409);
    const afterRelease = (await rows<{ n: number }>(`SELECT count(*) AS n FROM deploys WHERE site_id = ?`, siteId))[0].n;
    expect(afterRelease).toBe(before);

    // A switching deploy cannot finish after its holder released the lease.
    await resetLease();
    const released = await takeLease(admin, siteId, 'holder-a', 900);
    const switching = await recordDeploySwitching(admin, {
      site_id: siteId,
      lease_epoch: released.epoch,
      holder: 'holder-a',
      target: 'bun',
    });
    await releaseLease(admin, siteId, 'holder-a', released.epoch);
    const releasedFinish = await failure(
      finishWithHolder(admin, switching.id, released.epoch, 'active', 'holder-a'),
    );
    expect(releasedFinish).toBeInstanceOf(RegistryError);
    expect((releasedFinish as RegistryError).status).toBe(409);
    const unchangedAfterRelease = await one<{ state: string; activated_at: string | null }>(
      `SELECT state, activated_at FROM deploys WHERE id = ?`,
      switching.id,
    );
    expect(unchangedAfterRelease).toEqual({ state: 'switching', activated_at: null });
  });

  it('F3: the fence reads the clock when the statement runs, not when the caller sampled it', async () => {
    await resetLease();
    await execute(`DELETE FROM deploys`);
    const siteId = await leaseSite();
    // Start inside one second, away from its edge.
    if (Date.now() % 1000 > 800) {
      await new Promise((resolve) => setTimeout(resolve, 1000 - (Date.now() % 1000) + 30));
    }
    const taken = await takeLease(admin, siteId, 'holder-a', 900);
    const sampledSecond = Math.floor(Date.now() / 1000);
    // The lease expires while the statement is in flight: the seam waits for the
    // next second and expires the lease on the second the caller would have sampled.
    const restore = beforeNextBatch(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1000 - (Date.now() % 1000) + 30));
      await execute(`UPDATE site_lease SET expires_at = ? WHERE site_id = ?`, sampledSecond, siteId);
    });
    try {
      const error = await failure(
        recordDeploySwitching(admin, { site_id: siteId, lease_epoch: taken.epoch, holder: 'holder-a', target: 'bun' }),
      );
      expect(error).toBeInstanceOf(RegistryError);
      expect((error as RegistryError).status).toBe(409);
    } finally {
      restore();
    }
    expect(await rows<{ id: number }>(`SELECT id FROM deploys WHERE site_id = ?`, siteId)).toEqual([]);
  });

  it('F9: recordDeploySwitching refuses a withdrawal; listDeployWithdrawals lists withdrawal rows', async () => {
    await resetLease();
    await execute(`DELETE FROM deploys`);
    const siteId = await leaseSite();
    const lease = await takeLease(admin, siteId, 'holder-w', 900);
    const withdrawalInput = {
      site_id: siteId,
      kind: 'withdrawal' as const,
      lease_epoch: lease.epoch,
      holder: 'holder-w',
    };
    const error = await failure(recordDeploySwitching(admin, withdrawalInput));
    expect(error).toBeInstanceOf(RegistryError);
    expect((error as RegistryError).status).toBe(409);
    const stored = await rows<{ id: number }>(`SELECT id FROM deploys WHERE site_id = ?`, siteId);
    expect(stored).toEqual([]);

    await execute(
      `INSERT INTO deploys (site_id, kind, state, actor_sub, lease_epoch) VALUES (?, 'withdrawal', 'pending', ?, 7)`,
      siteId,
      admin.sub,
    );
    const listed = await listDeployWithdrawals(admin, siteId);
    expect(listed.map((row) => row.kind)).toEqual(['withdrawal']);
  });

  it('F11 (take): a live lease on one site does not delay another site, and leaves the first site’s row unchanged', async () => {
    await resetLease();
    const siteA = await createSite(admin, { slug: 'f11-take-a', name: 'F11 take A', runtime: 'bun' });
    const siteB = await createSite(admin, { slug: 'f11-take-b', name: 'F11 take B', runtime: 'bun' });
    const first = await takeLease(admin, siteA.id, 'holder-a', 900);
    const second = await takeLease(admin, siteB.id, 'holder-b', 900);
    expect(first.epoch).toBe(1);
    expect(second.epoch).toBe(1);
    expect(await leaseRow(siteA.id)).toEqual({
      holder: 'holder-a',
      epoch: 1,
      expires_at: first.expires_at,
    });
    expect(await leaseRow(siteB.id)).toEqual({
      holder: 'holder-b',
      epoch: 1,
      expires_at: second.expires_at,
    });
  });

  it('F11 (renew, release): renewal and release change only the named site’s lease', async () => {
    await resetLease();
    const siteA = await createSite(admin, { slug: 'f11-renew-release-a', name: 'F11 renew/release A', runtime: 'bun' });
    const siteB = await createSite(admin, { slug: 'f11-renew-release-b', name: 'F11 renew/release B', runtime: 'bun' });
    const a = await takeLease(admin, siteA.id, 'h', 60);
    const b = await takeLease(admin, siteB.id, 'h', 600);
    expect(a.epoch).toBe(1);
    expect(b.epoch).toBe(1);
    const aBefore = await leaseRow(siteA.id);
    const bBefore = await leaseRow(siteB.id);

    const renewed = await renewLease(admin, siteA.id, 'h', 1, 900);
    expect(renewed.expires_at).toBeGreaterThan(aBefore.expires_at);
    expect(await leaseRow(siteB.id)).toEqual(bBefore);
    const aAfterRenew = await leaseRow(siteA.id);
    expect(aAfterRenew.expires_at).toBe(renewed.expires_at);

    await releaseLease(admin, siteB.id, 'h', 1);
    expect(await leaseRow(siteA.id)).toEqual(aAfterRenew);
    expect((await leaseRow(siteB.id)).expires_at).toBe(0);
  });

  it('F11 (the fence): the deploy fence names the deploy row’s own site', async () => {
    await resetLease();
    const siteA = await createSite(admin, { slug: 'f11-fence-a', name: 'F11 fence A', runtime: 'bun' });
    const siteB = await createSite(admin, { slug: 'f11-fence-b', name: 'F11 fence B', runtime: 'bun' });
    const first = await takeLease(admin, siteA.id, 'h', 900);
    expect(first.epoch).toBe(1);
    await releaseLease(admin, siteA.id, 'h', 1);
    const second = await takeLease(admin, siteA.id, 'h', 900);
    expect(second.epoch).toBe(2);
    const b = await takeLease(admin, siteB.id, 'h', 900);
    expect(b.epoch).toBe(1);

    const deploy = await recordDeploySwitching(admin, {
      site_id: siteB.id,
      kind: 'deploy',
      holder: 'h',
      lease_epoch: 1,
      target: 'bun',
    });
    expect(deploy.state).toBe('switching');
    expect(deploy.lease_epoch).toBe(1);
    await finishDeploy(admin, deploy.id, 1, 'active', 'h');
    const finished = await one<{ state: string; activated_at: string | null }>(
      `SELECT state, activated_at FROM deploys WHERE id = ?`,
      deploy.id,
    );
    expect(finished?.state).toBe('active');
    expect(finished?.activated_at).not.toBeNull();
  });
});
