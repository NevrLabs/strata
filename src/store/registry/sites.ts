/**
 * R1 — the registry's `sites` store (design v0.8 §4.1, §4.3; K16). `Site`
 * omits `operator_token_sha256`; `siteTokenHash` is the one reader of it
 * (K16: a dashboard payload never carries it).
 */
import { registryAudit } from './audit';
import { registryDb } from './db';
import { NEXT_SITE_ID_SQL } from './provision';
import {
  RegistryError,
  translateConflict,
  type Operator,
  type RestrictedMode,
  type Site,
  type SiteHome,
  type SiteRuntime,
  type SiteTarget,
} from './types';

const SITE_COLUMNS = `id, slug, name, domain, runtime, target, repo, push_subject, push_audience,
  home, restricted_mode, db_ref, files_ref, oidc_issuer, oidc_client_ref, provisioned_at, created_at`;

export interface CreateSiteInput {
  slug: string;
  name: string;
  runtime: SiteRuntime;
  target?: SiteTarget;
  domain?: string | null;
  repo?: string | null;
  push_subject?: string | null;
  push_audience?: string | null;
  home?: SiteHome;
  restricted_mode?: RestrictedMode;
  db_ref?: string | null;
  files_ref?: string | null;
  oidc_issuer?: string | null;
  oidc_client_ref?: string | null;
  /** Provisioning/adoption (R3/R4) installs the hash; the HTTP registration route refuses it (G3). */
  operator_token_sha256?: string | null;
  provisioned_at?: string | null;
}

export async function createSite(operator: Operator, input: CreateSiteInput): Promise<Site> {
  const db = registryDb();
  const insert = db
    .prepare(
      `INSERT INTO sites (id, slug, name, runtime, target, domain, repo, push_subject, push_audience,
         home, restricted_mode, db_ref, files_ref, oidc_issuer, oidc_client_ref,
         operator_token_sha256, provisioned_at)
       VALUES (${NEXT_SITE_ID_SQL}, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       RETURNING ${SITE_COLUMNS}`,
    )
    .bind(
      input.slug,
      input.name,
      input.runtime,
      input.target ?? 'auto',
      input.domain ?? null,
      input.repo ?? null,
      input.push_subject ?? null,
      input.push_audience ?? null,
      input.home ?? 'docs',
      input.restricted_mode ?? 'hidden',
      input.db_ref ?? null,
      input.files_ref ?? null,
      input.oidc_issuer ?? null,
      input.oidc_client_ref ?? null,
      input.operator_token_sha256 ?? null,
      input.provisioned_at ?? null,
    );
  const audit = db
    .prepare(
      `INSERT INTO registry_audit (actor_sub, site_id, action, status, detail_json)
       VALUES (?, (SELECT id FROM sites WHERE slug = ?), 'site_register', 'ok', ?)`,
    )
    .bind(
      operator.sub,
      input.slug,
      JSON.stringify({ slug: input.slug, name: input.name, runtime: input.runtime }),
    );
  try {
    const results = await db.batch<Site>([insert, audit]);
    return results[0].results[0];
  } catch (error) {
    return translateConflict(error, `site slug ${JSON.stringify(input.slug)} already exists`);
  }
}

export async function getSite(operator: Operator, id: number): Promise<Site | null> {
  return registryDb()
    .prepare(`SELECT ${SITE_COLUMNS} FROM sites WHERE id = ?`)
    .bind(id)
    .first<Site>();
}

export async function getSiteBySlug(operator: Operator, slug: string): Promise<Site | null> {
  return registryDb()
    .prepare(`SELECT ${SITE_COLUMNS} FROM sites WHERE slug = ?`)
    .bind(slug)
    .first<Site>();
}

export async function listSites(_operator: Operator): Promise<Site[]> {
  const { results } = await registryDb()
    .prepare(`SELECT ${SITE_COLUMNS} FROM sites ORDER BY id`)
    .all<Site>();
  return results;
}

/**
 * K15 (D7): the site behind a presented operator token — `sha256(token)`
 * looked up by hash; the caller compares the stored value with the computed
 * one in constant time. Unknown or null: null (the one 404 at the route).
 */
export async function findSiteByTokenHash(
  _operator: Operator,
  hash: string,
): Promise<{ id: number; operator_token_sha256: string } | null> {
  const row = await registryDb()
    .prepare(`SELECT id, operator_token_sha256 FROM sites WHERE operator_token_sha256 = ?`)
    .bind(hash)
    .first<{ id: number; operator_token_sha256: string | null }>();
  if (!row || !row.operator_token_sha256) return null;
  return { id: row.id, operator_token_sha256: row.operator_token_sha256 };
}

/** K16: the one reader of the site's operator-token hash. */
export async function siteTokenHash(operator: Operator, id: number): Promise<string | null> {
  const row = await registryDb()
    .prepare(`SELECT operator_token_sha256 FROM sites WHERE id = ?`)
    .bind(id)
    .first<{ operator_token_sha256: string | null }>();
  return row?.operator_token_sha256 ?? null;
}

export interface SiteSettingsPatch {
  name?: string;
  domain?: string | null;
  home?: SiteHome;
  restricted_mode?: RestrictedMode;
}

/** §4.2-projection-visible settings, batched with `site_settings_change`. */
export async function setSiteSettings(
  operator: Operator,
  id: number,
  patch: SiteSettingsPatch,
): Promise<Site> {
  const sets: string[] = [];
  const values: unknown[] = [];
  const changedKeys: string[] = [];
  if (patch.name !== undefined) {
    if (typeof patch.name !== 'string' || patch.name === '') {
      throw new RegistryError(400, 'name must be a non-empty string');
    }
    sets.push('name = ?');
    values.push(patch.name);
    changedKeys.push('name');
  }
  if (patch.domain !== undefined) {
    sets.push('domain = ?');
    values.push(patch.domain);
    changedKeys.push('domain');
  }
  if (patch.home !== undefined) {
    if (patch.home !== 'docs' && patch.home !== 'site') {
      throw new RegistryError(400, `refused home ${JSON.stringify(patch.home)}`);
    }
    sets.push('home = ?');
    values.push(patch.home);
    changedKeys.push('home');
  }
  if (patch.restricted_mode !== undefined) {
    if (patch.restricted_mode !== 'hidden' && patch.restricted_mode !== 'teaser') {
      throw new RegistryError(400, `refused restricted_mode ${JSON.stringify(patch.restricted_mode)}`);
    }
    sets.push('restricted_mode = ?');
    values.push(patch.restricted_mode);
    changedKeys.push('restricted_mode');
  }
  if (sets.length === 0) throw new RegistryError(400, 'no site settings to change');
  const db = registryDb();
  const current = await getSite(operator, id);
  if (!current) throw new RegistryError(404, `site ${id} not found`);
  const update = db
    .prepare(`UPDATE sites SET ${sets.join(', ')} WHERE id = ?`)
    .bind(...values, id);
  const audit = registryAudit(db, operator, {
    site_id: id,
    action: 'site_settings_change',
    status: 'ok',
    detail_json: { site_id: id, slug: current.slug, keys: changedKeys },
  });
  await db.batch([update, audit]);
  const site = await getSite(operator, id);
  if (!site) throw new RegistryError(404, `site ${id} not found`);
  return site;
}
