/**
 * R1 — L4's proof (design v0.8 §3.3, L4, L14; K15, K16): a `secrets` row
 * holds no plaintext, `withSecret` is the one unseal, wrong keys refuse
 * before the callback runs, `listSecrets` carries no ciphertext, rotation
 * revokes the old row (the one 404 for unknown or revoked), and the audit
 * names kind and name only.
 */
import { describe, expect, it } from 'vitest';

import {
  listSecrets,
  putSecret,
  revokeSecret,
  rotateSecret,
  withSecret,
} from '../../src/store/registry/secrets';
import { createSite } from '../../src/store/registry/sites';
import { RegistryError, systemActor } from '../../src/store/registry/types';
import { admin, execute, failure, one, rows } from './helpers';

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
    const siteId = await site('secret-iv');
    const first = await putSecret(admin, {
      site_id: siteId,
      kind: 'oidc_client',
      name: 'oidc-a',
      plaintext: CANARY,
    });
    const second = await putSecret(admin, {
      site_id: siteId,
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
    const row = await putSecret(admin, {
      site_id: siteId,
      kind: 'github_pull',
      name: 'pull',
      plaintext: CANARY,
    });
    const matched = await withSecret(admin, row.id, (plaintext) => plaintext === CANARY);
    expect(matched).toBe(true);

    let seen = '';
    await withSecret(admin, row.id, (plaintext) => {
      seen = plaintext;
    });
    expect(seen).toBe(CANARY);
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

    const value = await withSecret(admin, rotated.id, (plaintext) => plaintext);
    expect(value).toBe('rotated-value-123');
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
    const row = await putSecret(admin, {
      site_id: siteId,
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

    await putSecret(systemActor, {
      site_id: siteId,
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
});
