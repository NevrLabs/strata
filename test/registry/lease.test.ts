/**
 * R1 — K20's registry half (design v0.8 §4.1): `site_lease` is a
 * compare-and-set with a fencing epoch. A live lease is not taken; a stale
 * epoch changes nothing and answers 409.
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
import { RegistryError } from '../../src/store/registry/types';
import { admin, execute, failure, one } from './helpers';

interface LeaseSnapshot {
  holder: string;
  epoch: number;
  expires_at: number;
}

async function leaseRow(): Promise<LeaseSnapshot> {
  const row = await one<LeaseSnapshot>(`SELECT holder, epoch, expires_at FROM site_lease WHERE id = 1`);
  if (!row) throw new Error('site_lease row missing');
  return row;
}

async function resetLease(): Promise<void> {
  await execute(`DELETE FROM site_lease`);
}

describe('site_lease compare-and-set and fencing epoch (K20)', () => {
  it('refuses a second take while the lease is live, then takes it after the TTL with epoch + 1', async () => {
    await resetLease();
    const first = await takeLease(admin, 'holder-a', 900);
    expect(first.epoch).toBe(1);

    const error = await failure(takeLease(admin, 'holder-b', 900));
    expect(error).toBeInstanceOf(RegistryError);
    expect((error as RegistryError).status).toBe(409);
    const live = await leaseRow();
    expect(live.holder).toBe('holder-a');
    expect(live.epoch).toBe(1);

    await execute(`UPDATE site_lease SET expires_at = 0 WHERE id = 1`);
    const second = await takeLease(admin, 'holder-b', 900);
    expect(second.epoch).toBe(2);
    const taken = await leaseRow();
    expect(taken.holder).toBe('holder-b');
    expect(taken.epoch).toBe(2);
  });

  it('renewLease with a previous epoch is refused and leaves expires_at unchanged', async () => {
    await resetLease();
    const taken = await takeLease(admin, 'holder-a', 900);
    const before = await leaseRow();

    const stale = await failure(renewLease(admin, 'holder-a', taken.epoch - 1, 900));
    expect(stale).toBeInstanceOf(RegistryError);
    expect((stale as RegistryError).status).toBe(409);
    const afterStale = await leaseRow();
    expect(afterStale.expires_at).toBe(before.expires_at);

    const renewed = await renewLease(admin, 'holder-a', taken.epoch, 1800);
    expect(renewed.epoch).toBe(taken.epoch);
    expect((await leaseRow()).expires_at).toBe(renewed.expires_at);
  });

  it('releaseLease expires the lease and the next take increments the epoch again', async () => {
    await resetLease();
    const first = await takeLease(admin, 'holder-a', 900);
    expect(first.epoch).toBe(1);

    const staleRelease = await failure(releaseLease(admin, 'holder-b', first.epoch));
    expect((staleRelease as RegistryError).status).toBe(409);

    await releaseLease(admin, 'holder-a', first.epoch);
    const second = await takeLease(admin, 'holder-b', 900);
    expect(second.epoch).toBe(2);
    expect((await leaseRow()).holder).toBe('holder-b');
  });

  it('finishDeploy with a stale epoch is refused and leaves the row unchanged', async () => {
    await resetLease();
    const site = await createSite(admin, { slug: 'lease-site', name: 'Lease site', runtime: 'bun' });
    const lease = await takeLease(admin, 'holder-a', 900);
    const deploy = await recordDeploySwitching(admin, {
      site_id: site.id,
      lease_epoch: lease.epoch,
      target: 'bun',
    });
    expect(deploy.state).toBe('switching');
    expect(deploy.lease_epoch).toBe(lease.epoch);

    const stale = await failure(finishDeploy(admin, deploy.id, lease.epoch + 1, 'active'));
    expect(stale).toBeInstanceOf(RegistryError);
    expect((stale as RegistryError).status).toBe(409);
    const unchanged = await one<{ state: string; activated_at: string | null }>(
      `SELECT state, activated_at FROM deploys WHERE id = ?`,
      deploy.id,
    );
    expect(unchanged).toEqual({ state: 'switching', activated_at: null });

    await finishDeploy(admin, deploy.id, lease.epoch, 'active', '{"version_id":"v1"}');
    const finished = await one<{ state: string; activated_at: string | null; receipt_json: string | null }>(
      `SELECT state, activated_at, receipt_json FROM deploys WHERE id = ?`,
      deploy.id,
    );
    expect(finished?.state).toBe('active');
    expect(finished?.activated_at).not.toBeNull();
    expect(finished?.receipt_json).toBe('{"version_id":"v1"}');
  });

  it('records a deploy row switching in one batch, and lists withdrawal rows by site', async () => {
    await resetLease();
    const site = await createSite(admin, { slug: 'deploy-site', name: 'Deploy site', runtime: 'bun' });
    const withdrawal = await recordDeploySwitching(admin, {
      site_id: site.id,
      kind: 'withdrawal',
      lease_epoch: 7,
    });
    expect(withdrawal.kind).toBe('withdrawal');
    expect(withdrawal.state).toBe('switching');
    expect(withdrawal.actor_sub).toBe(admin.sub);

    const listed = await listDeployWithdrawals(admin, site.id);
    expect(listed.map((row) => row.id)).toEqual([withdrawal.id]);
  });
});
