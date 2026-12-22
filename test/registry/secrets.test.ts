/**
 * R1 — L4's proof (design v0.8 §3.3, L4, L14; K15, K16): a `secrets` row
 * holds no plaintext, `withSecret` is the one unseal, wrong keys refuse
 * before the callback runs, `listSecrets` carries no ciphertext, rotation
 * revokes the old row (the one 404 for unknown or revoked), and the audit
 * names kind and name only.
 */
import { describe, expect, it } from 'vitest';

import { createProject } from '../../src/store/registry/projects';
import {
  listSecrets,
  putSecret,
  revokeSecret,
  rotateSecret,
  withSecret,
} from '../../src/store/registry/secrets';
import { createSite } from '../../src/store/registry/sites';
import { createSource } from '../../src/store/registry/sources';
import { RegistryError, systemActor, type Operator } from '../../src/store/registry/types';
import { admin, beforeNextBatch, execute, failure, one, rows } from './helpers';

// Throwaway test keys (32 bytes, base64) — not real secrets. KEY_A matches
// the test binding in vitest.config.ts and test/bun/db.test.ts.
const KEY_B = 'QkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkI=';
const CANARY = 'canary-secret-value-7f3a9c';

function b64u(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Seal with a key other than the configured one, to prove a wrong-key unseal refuses. */
async function sealWithOtherKey(plaintext: string): Promise<string> {
  const raw = Uint8Array.from(atob(KEY_B), (character) => character.charCodeAt(0));
  const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(plaintext)),
  );
  return `v1:${b64u(iv)}:${b64u(sealed)}`;
}

async function site(slug: string): Promise<number> {
  const created = await createSite(admin, { slug, name: `Site ${slug}`, runtime: 'bun' });
  return created.id;
}

describe('registry secrets (L4, K15, K16)', () => {
  it('stores no plaintext: ciphertext starts with v1: and contains none of the canary', async () => {
    const siteId = await site('secret-put');
    const row = await putSecret(admin, {
      site_id: siteId,
      kind: 'site_operator',
      name: 'operator',
      plaintext: CANARY,
    });
    expect(row.key_version).toBe(1);
    const stored = await one<{ ciphertext: string }>(
      `SELECT ciphertext FROM secrets WHERE id = ?`,
      row.id,
    );
    expect(stored?.ciphertext.startsWith('v1:')).toBe(true);
    expect(stored?.ciphertext).not.toContain(CANARY);
  });

  it('uses a fresh iv per seal: two puts of one value differ', async () => {
    const firstSite = await site('secret-iv-a');
    const secondSite = await site('secret-iv-b');
    const first = await putSecret(admin, {
      site_id: firstSite,
      kind: 'oidc_client',
      name: 'oidc-a',
      plaintext: CANARY,
    });
    const second = await putSecret(admin, {
      site_id: secondSite,
      kind: 'oidc_client',
      name: 'oidc-b',
      plaintext: CANARY,
    });
    const firstRow = await one<{ ciphertext: string }>(`SELECT ciphertext FROM secrets WHERE id = ?`, first.id);
    const secondRow = await one<{ ciphertext: string }>(`SELECT ciphertext FROM secrets WHERE id = ?`, second.id);
    expect(firstRow?.ciphertext).not.toBe(secondRow?.ciphertext);
  });

  it('withSecret hands the callback the canary and returns only the callback result', async () => {
    const siteId = await site('secret-with');
    const project = await createProject(admin, {
      site_id: siteId,
      slug: 'docs',
      source_kind: 'github_pull',
    });
    const row = await putSecret(admin, {
      site_id: siteId,
      project_id: project.id,
      kind: 'github_pull',
      name: 'pull',
      plaintext: CANARY,
    });
    const matched = await withSecret(admin, row.id, (plaintext) => plaintext === CANARY);
    expect(matched).toBe(true);
  });

  it('a ciphertext sealed under a different key refuses and the callback never runs', async () => {
    const siteId = await site('secret-wrong-key');
    const ciphertext = await sealWithOtherKey(CANARY);
    await execute(
      `INSERT INTO secrets (site_id, kind, name, ciphertext) VALUES (?, 'github_write', 'other-key', ?)`,
      siteId,
      ciphertext,
    );
    const row = await one<{ id: number }>(`SELECT id FROM secrets WHERE name = 'other-key'`);
    if (!row) throw new Error('fixture secret missing');
    let ran = false;
    const error = await failure(
      withSecret(admin, row.id, () => {
        ran = true;
        return 'x';
      }),
    );
    expect(error).toBeInstanceOf(RegistryError);
    expect(ran).toBe(false);
  });

  it('listSecrets returns names and dates only, with no ciphertext or plaintext key', async () => {
    const siteId = await site('secret-list');
    await putSecret(admin, {
      site_id: siteId,
      kind: 'cloudflare_operator',
      name: 'cf',
      plaintext: CANARY,
    });
    const listed = await listSecrets(admin, siteId);
    expect(listed.length).toBe(1);
    expect(listed[0].name).toBe('cf');
    expect('ciphertext' in listed[0]).toBe(false);
    expect('plaintext' in listed[0]).toBe(false);
    expect(JSON.stringify(listed)).not.toContain(CANARY);
  });

  it('rotateSecret inserts a rotated row, revokes the old one, and withSecret on the old row is 404', async () => {
    const siteId = await site('secret-rotate');
    const original = await putSecret(admin, {
      site_id: siteId,
      kind: 'site_operator',
      name: 'rotating',
      plaintext: CANARY,
    });
    const rotated = await rotateSecret(admin, original.id, 'rotated-value-123');
    expect(rotated.id).not.toBe(original.id);
    expect(rotated.site_id).toBe(siteId);
    expect(rotated.rotated_at).not.toBeNull();

    const old = await one<{ revoked_at: string | null }>(
      `SELECT revoked_at FROM secrets WHERE id = ?`,
      original.id,
    );
    expect(old?.revoked_at).not.toBeNull();

    const error = await failure(withSecret(admin, original.id, () => 'never'));
    expect(error).toBeInstanceOf(RegistryError);
    expect((error as RegistryError).status).toBe(404);

    const matches = await withSecret(admin, rotated.id, (plaintext) => plaintext === 'rotated-value-123');
    expect(matches).toBe(true);
    expect((await listSecrets(admin, siteId)).map((row) => row.id)).toEqual([rotated.id]);
  });

  it('revokeSecret makes withSecret answer the one 404, and unknown ids are 404 too', async () => {
    const siteId = await site('secret-revoke');
    const row = await putSecret(admin, {
      site_id: siteId,
      kind: 'github_write',
      name: 'write',
      plaintext: CANARY,
    });
    await revokeSecret(admin, row.id);
    const revoked = await failure(withSecret(admin, row.id, () => 'never'));
    expect((revoked as RegistryError).status).toBe(404);

    const unknown = await failure(withSecret(admin, 999999, () => 'never'));
    expect((unknown as RegistryError).status).toBe(404);
    const revokeAgain = await failure(revokeSecret(admin, row.id));
    expect((revokeAgain as RegistryError).status).toBe(404);
  });

  it('writes a secret_rotate audit row with the actor sub, naming kind and name and never the value', async () => {
    const siteId = await site('secret-audit');
    const auditedProject = await createProject(admin, {
      site_id: siteId,
      slug: 'audited',
      source_kind: 'github_pull',
    });
    const row = await putSecret(admin, {
      site_id: siteId,
      project_id: auditedProject.id,
      kind: 'github_pull',
      name: 'audited',
      plaintext: CANARY,
    });
    const byOperator = await rows<{ actor_sub: string | null; detail_json: string | null; site_id: number | null }>(
      `SELECT actor_sub, detail_json, site_id FROM registry_audit WHERE action = 'secret_rotate' AND site_id = ?`,
      siteId,
    );
    expect(byOperator.length).toBeGreaterThan(0);
    const match = byOperator.find((audit) => (audit.detail_json ?? '').includes(`"name":"audited"`));
    expect(match?.actor_sub).toBe(admin.sub);
    expect(match?.detail_json ?? '').toContain('"kind":"github_pull"');
    expect(match?.detail_json ?? '').not.toContain(CANARY);
    expect(row.name).toBe('audited');

    const systemProject = await createProject(admin, {
      site_id: siteId,
      slug: 'system-row',
      source_kind: 'github_pull',
    });
    await putSecret(systemActor, {
      site_id: siteId,
      project_id: systemProject.id,
      kind: 'github_pull',
      name: 'system-row',
      plaintext: CANARY,
    });
    const system = await rows<{ actor_sub: string | null }>(
      `SELECT actor_sub FROM registry_audit WHERE action = 'secret_rotate' AND site_id = ? AND actor_sub IS NULL`,
      siteId,
    );
    expect(system.length).toBe(1);
  });

  it('F1: a second live site_operator secret for one site is refused with 409', async () => {
    const siteId = await site('secret-unique-site');
    await putSecret(admin, {
      site_id: siteId,
      kind: 'site_operator',
      name: 'first',
      plaintext: CANARY,
    });
    const duplicate = await failure(
      putSecret(admin, {
        site_id: siteId,
        kind: 'site_operator',
        name: 'second',
        plaintext: CANARY,
      }),
    );
    expect(duplicate).toBeInstanceOf(RegistryError);
    expect((duplicate as RegistryError).status).toBe(409);
    const live = await rows<{ name: string }>(
      `SELECT name FROM secrets WHERE site_id = ? AND kind = 'site_operator' AND revoked_at IS NULL`,
      siteId,
    );
    expect(live.map((row) => row.name)).toEqual(['first']);
  });

  it('G1: github_pull requires an owning project and takes its site; other kinds must match their site', async () => {
    const siteA = await site('secret-custody-a');
    const siteB = await site('secret-custody-b');
    const projectA = await createProject(admin, { site_id: siteA, slug: 'docs', source_kind: 'github_pull' });
    const projectB = await createProject(admin, { site_id: siteB, slug: 'docs', source_kind: 'github_pull' });

    const noProject = await failure(
      putSecret(admin, { site_id: siteA, kind: 'github_pull', name: 'no-project', plaintext: CANARY }),
    );
    expect(noProject).toBeInstanceOf(RegistryError);
    expect((noProject as RegistryError).status).toBe(400);
    expect(await rows(`SELECT id FROM secrets WHERE name = 'no-project'`)).toEqual([]);

    const owned = await putSecret(admin, {
      project_id: projectA.id,
      kind: 'github_pull',
      name: 'owned',
      plaintext: CANARY,
    });
    expect(owned.site_id).toBe(siteA);
    expect(owned.project_id).toBe(projectA.id);

    const wrongSite = await failure(
      putSecret(admin, {
        site_id: siteB,
        project_id: projectA.id,
        kind: 'github_pull',
        name: 'wrong-site',
        plaintext: CANARY,
      }),
    );
    expect(wrongSite).toBeInstanceOf(RegistryError);
    expect((wrongSite as RegistryError).status).toBe(400);
    expect(await rows(`SELECT id FROM secrets WHERE name = 'wrong-site'`)).toEqual([]);

    const writeOtherSite = await failure(
      putSecret(admin, {
        site_id: siteA,
        project_id: projectB.id,
        kind: 'github_write',
        name: 'write-b',
        plaintext: CANARY,
      }),
    );
    expect(writeOtherSite).toBeInstanceOf(RegistryError);
    expect((writeOtherSite as RegistryError).status).toBe(400);
    expect(await rows(`SELECT id FROM secrets WHERE name = 'write-b'`)).toEqual([]);
    // K12: a refused put writes no success row — its audit is gated on the inserted ciphertext.
    expect(await rows(`SELECT id FROM registry_audit WHERE detail_json LIKE '%"name":"write-b"%'`)).toEqual([]);

    const writeSameSite = await putSecret(admin, {
      site_id: siteA,
      project_id: projectA.id,
      kind: 'github_write',
      name: 'write-a',
      plaintext: CANARY,
    });
    expect(writeSameSite.site_id).toBe(siteA);
    expect(writeSameSite.project_id).toBe(projectA.id);
    expect(await rows(`SELECT id FROM registry_audit WHERE detail_json LIKE '%"name":"write-a"%'`)).toHaveLength(1);
  });

  it('F1: a revoke that loses its own race after the pre-read answers 404 and writes no audit', async () => {
    const siteId = await site('secret-race-revoke-revoke');
    const project = await createProject(admin, {
      site_id: siteId,
      slug: 'docs',
      source_kind: 'github_pull',
    });
    const original = await putSecret(admin, {
      site_id: siteId,
      project_id: project.id,
      kind: 'github_pull',
      name: 'revoke-race',
      plaintext: CANARY,
    });
    const source = await createSource(admin, {
      project_id: project.id,
      kind: 'github_pull',
      repo: 'acme/docs',
      ref: 'main',
      credential_id: original.id,
    });
    const otherOperator: Operator = { sub: 'operator-2', perms: ['site:admin'] };
    // Frozen time: both revokes stamp the same second, so only the marker this
    // call wrote distinguishes the winner from the loser.
    const RealDate = globalThis.Date;
    const frozen = RealDate.now();
    class FrozenDate extends RealDate {
      constructor(value?: number | string | Date) {
        super(value ?? frozen);
      }
      static override now(): number {
        return frozen;
      }
    }
    globalThis.Date = FrozenDate as unknown as DateConstructor;
    const restore = beforeNextBatch(async () => {
      await revokeSecret(otherOperator, original.id);
    });
    try {
      const error = await failure(revokeSecret(admin, original.id));
      expect(error).toBeInstanceOf(RegistryError);
      expect((error as RegistryError).status).toBe(404);
    } finally {
      restore();
      globalThis.Date = RealDate;
    }
    const audits = await rows<{ actor_sub: string | null; detail_json: string | null }>(
      `SELECT actor_sub, detail_json FROM registry_audit WHERE action = 'secret_rotate' AND site_id = ?`,
      siteId,
    );
    const revokes = audits.filter((audit) => (audit.detail_json ?? '').includes('"action":"revoke"'));
    expect(revokes.length).toBe(1);
    expect(revokes[0].actor_sub).toBe(otherOperator.sub);
    expect(revokes[0].actor_sub).not.toBe(admin.sub);
    const linked = await one<{ credential_id: number | null }>(
      `SELECT credential_id FROM sources WHERE id = ?`,
      source.id,
    );
    expect(linked?.credential_id).toBeNull();
    const revoked = await one<{ revoked_at: string | null; ciphertext: string }>(
      `SELECT revoked_at, ciphertext FROM secrets WHERE id = ?`,
      original.id,
    );
    expect(revoked?.revoked_at).not.toBeNull();
    expect(revoked?.ciphertext.startsWith('revoked:')).toBe(true);
  });

  it('F1: a revoke between the pre-read and the batch refuses rotation with no successor, audit or retarget', async () => {
    const siteId = await site('secret-race-revoke');
    const project = await createProject(admin, {
      site_id: siteId,
      slug: 'docs',
      source_kind: 'github_pull',
    });
    const original = await putSecret(admin, {
      site_id: siteId,
      project_id: project.id,
      kind: 'github_pull',
      name: 'race-pull',
      plaintext: CANARY,
    });
    const source = await createSource(admin, {
      project_id: project.id,
      kind: 'github_pull',
      repo: 'acme/docs',
      ref: 'main',
      credential_id: original.id,
    });
    const restore = beforeNextBatch(async () => {
      // A racing revoke lands first, with a timestamp far from this batch's.
      await execute(`UPDATE secrets SET revoked_at = '2000-01-01 00:00:00' WHERE id = ?`, original.id);
    });
    try {
      const error = await failure(rotateSecret(admin, original.id, 'successor-value'));
      expect(error).toBeInstanceOf(RegistryError);
      expect((error as RegistryError).status).toBe(404);
    } finally {
      restore();
    }
    const live = await rows<{ id: number }>(
      `SELECT id FROM secrets WHERE project_id = ? AND kind = 'github_pull' AND revoked_at IS NULL`,
      project.id,
    );
    expect(live).toEqual([]);
    const audits = await rows<{ detail_json: string | null }>(
      `SELECT detail_json FROM registry_audit WHERE action = 'secret_rotate' AND site_id = ?`,
      siteId,
    );
    expect(audits.filter((audit) => (audit.detail_json ?? '').includes('"action":"rotate"')).length).toBe(0);
    const linked = await one<{ credential_id: number | null }>(
      `SELECT credential_id FROM sources WHERE id = ?`,
      source.id,
    );
    expect(linked?.credential_id).toBe(original.id);
  });

  it('F1: a racing revoke in the same second still refuses rotation; a revoke destroys the sealed value', async () => {
    const siteId = await site('secret-race-same-second');
    const project = await createProject(admin, {
      site_id: siteId,
      slug: 'docs',
      source_kind: 'github_pull',
    });
    const original = await putSecret(admin, {
      site_id: siteId,
      project_id: project.id,
      kind: 'github_pull',
      name: 'race-same-second',
      plaintext: CANARY,
    });
    // `nowIso()` reads the global Date: frozen, the racing revoke and the
    // rotation share one instant, so a gate on `revoked_at = at` could not tell
    // them apart. The gate is the marker this call's own revoke writes.
    const RealDate = globalThis.Date;
    const frozen = RealDate.now();
    class FrozenDate extends RealDate {
      constructor(value?: number | string | Date) {
        super(value ?? frozen);
      }
      static override now(): number {
        return frozen;
      }
    }
    globalThis.Date = FrozenDate as unknown as DateConstructor;
    const restore = beforeNextBatch(async () => {
      await revokeSecret(admin, original.id);
    });
    try {
      const error = await failure(rotateSecret(admin, original.id, 'successor-value'));
      expect(error).toBeInstanceOf(RegistryError);
      expect((error as RegistryError).status).toBe(404);
    } finally {
      restore();
      globalThis.Date = RealDate;
    }
    const live = await rows<{ id: number }>(
      `SELECT id FROM secrets WHERE project_id = ? AND kind = 'github_pull' AND revoked_at IS NULL`,
      project.id,
    );
    expect(live).toEqual([]);
    const rotateAudits = await rows<{ detail_json: string | null }>(
      `SELECT detail_json FROM registry_audit WHERE action = 'secret_rotate' AND site_id = ?`,
      siteId,
    );
    expect(rotateAudits.filter((audit) => (audit.detail_json ?? '').includes('"action":"rotate"')).length).toBe(0);
    // The revoke won: one revoke audit row, and the sealed value is gone.
    expect(rotateAudits.filter((audit) => (audit.detail_json ?? '').includes('"action":"revoke"')).length).toBe(1);
    const revoked = await one<{ revoked_at: string | null; ciphertext: string }>(
      `SELECT revoked_at, ciphertext FROM secrets WHERE id = ?`,
      original.id,
    );
    expect(revoked?.revoked_at).not.toBeNull();
    expect(revoked?.ciphertext.startsWith('revoked:')).toBe(true);
  });

  it('F1: two rotations of one id leave one successor, one rotate audit row and the source on the successor', async () => {
    const siteId = await site('secret-race-rotate');
    const project = await createProject(admin, {
      site_id: siteId,
      slug: 'docs',
      source_kind: 'github_pull',
    });
    const original = await putSecret(admin, {
      site_id: siteId,
      project_id: project.id,
      kind: 'github_pull',
      name: 'rot-pull',
      plaintext: CANARY,
    });
    const source = await createSource(admin, {
      project_id: project.id,
      kind: 'github_pull',
      repo: 'acme/docs',
      ref: 'main',
      credential_id: original.id,
    });
    const restore = beforeNextBatch(async () => {
      // Another rotation wins between this call's pre-read and its batch.
      await rotateSecret(admin, original.id, 'winner-value');
    });
    try {
      const error = await failure(rotateSecret(admin, original.id, 'loser-value'));
      expect(error).toBeInstanceOf(RegistryError);
      expect((error as RegistryError).status).toBe(404);
    } finally {
      restore();
    }
    const live = await rows<{ id: number }>(
      `SELECT id FROM secrets WHERE project_id = ? AND kind = 'github_pull' AND revoked_at IS NULL`,
      project.id,
    );
    expect(live.length).toBe(1);
    const successorId = live[0].id;
    const audits = await rows<{ detail_json: string | null }>(
      `SELECT detail_json FROM registry_audit WHERE action = 'secret_rotate' AND site_id = ?`,
      siteId,
    );
    const rotations = audits.filter((audit) => (audit.detail_json ?? '').includes('"action":"rotate"'));
    expect(rotations.length).toBe(1);
    const linked = await one<{ credential_id: number | null }>(
      `SELECT credential_id FROM sources WHERE id = ?`,
      source.id,
    );
    expect(linked?.credential_id).toBe(successorId);
  });
});
