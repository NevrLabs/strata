/**
 * The site's project dimension (design v0.8 §4.2, L3, L10): the projection
 * rows, the one `site` row, L10's longest-prefix assignment and the projection
 * write behind `POST /_strata/admin/projects` (A3).
 */
import { env } from 'cloudflare:workers';

import type { Reader } from './types';

export const ROOT_SLUG = 'root';

/** A1: the slug grammar — also the route's refusal rule. Every segment matches
 * [A-Za-z0-9][A-Za-z0-9._-]*, segments joined by single slashes (R1 fix 7). */
export const SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)*$/;

export interface Project {
  id: number;
  slug: string;
  source_kind: string;
  push_subject: string | null;
  push_audience: string | null;
  push_token_hash: string | null;
  compiler_repo: string | null;
  compiler_path: string | null;
  registry_id: string | number | null;
  registry_version: string | number | null;
  created_at: string;
}

export interface Site {
  id: number;
  registry_site_id: string | number | null;
  restricted_mode: 'hidden' | 'teaser';
  home: string | null;
  generation: number;
  publishing_build_id: string | null;
}

const PROJECT_COLUMNS = `id, slug, source_kind, push_subject, push_audience, push_token_hash,
  compiler_repo, compiler_path, registry_id, registry_version, created_at`;

/** A refusal the projection route answers: status and the body it carries. */
export class ProjectError extends Error {
  constructor(
    readonly status: 400 | 409,
    message: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

/**
 * The longest-matching-prefix subquery (L10), for SQL that lists pages across
 * projects: a row is visible only when its stored project is the one its path
 * names. The root project (empty prefix, slug `root`) catches the rest.
 */
export const projectOfPathSql = (alias = 'p'): string =>
  `(SELECT pr.id FROM projects pr
    WHERE pr.slug = 'root'
       OR ${alias}.path = '/' || pr.slug
       OR substr(${alias}.path, 1, length(pr.slug) + 2) = '/' || pr.slug || '/'
    ORDER BY (pr.slug = 'root'), length(pr.slug) DESC LIMIT 1)`;

export async function listProjects(): Promise<Project[]> {
  const { results } = await env.DB.prepare(`SELECT ${PROJECT_COLUMNS} FROM projects ORDER BY id`).all<Project>();
  return results;
}

/** L10 as one pure function over the project list: the longest matching prefix, the root project last. */
export function matchProject(projects: readonly Project[], path: string): Project | null {
  let best: Project | null = null;
  let root: Project | null = null;
  for (const project of projects) {
    if (project.slug === ROOT_SLUG) {
      root = project;
      continue;
    }
    const prefix = `/${project.slug}`;
    if ((path === prefix || path.startsWith(`${prefix}/`)) && (best === null || project.slug.length > best.slug.length)) {
      best = project;
    }
  }
  return best ?? root;
}

export async function projectForPath(path: string): Promise<Project | null> {
  return matchProject(await listProjects(), path);
}

/**
 * A source's project: the project its path_prefix names, or the root project
 * for an empty prefix. A non-empty prefix that matches no non-root project
 * returns null: its creation is refused (R1 fix 4).
 */
export async function projectForPrefix(prefix: string): Promise<Project | null> {
  const clean = prefix.replace(/^\/+/, '').replace(/\/+$/, '');
  const projects = await listProjects();
  if (clean === '') return projects.find((project) => project.slug === ROOT_SLUG) ?? null;
  const project = matchProject(projects, `/${clean}`);
  return project && project.slug !== ROOT_SLUG ? project : null;
}

export async function getSite(): Promise<Site | null> {
  return (
    (await env.DB.prepare(
      `SELECT id, registry_site_id, restricted_mode, home, generation, publishing_build_id FROM site WHERE id = 1`,
    ).first<Site>()) ?? null
  );
}

export interface SiteModeDb {
  prepare(sql: string): { first<T = Record<string, unknown>>(): Promise<T | null> };
}

/** A5: the local site row's mode — `hidden` unless a row says `teaser`. */
export async function localRestrictedMode(db: SiteModeDb): Promise<'hidden' | 'teaser'> {
  const row = await db.prepare(`SELECT restricted_mode FROM site WHERE id = 1`).first<{
    restricted_mode: string;
  }>();
  return row?.restricted_mode === 'teaser' ? 'teaser' : 'hidden';
}

/** A5: the mode is `hidden` (today's K2) everywhere until the control plane writes it. */
export async function restrictedMode(): Promise<'hidden' | 'teaser'> {
  return localRestrictedMode(env.DB);
}

export async function siteGeneration(): Promise<number> {
  const row = await env.DB.prepare(`SELECT generation FROM site WHERE id = 1`).first<{ generation: number }>();
  return row?.generation ?? 0;
}

export interface ProjectInput {
  slug?: unknown;
  source_kind?: unknown;
  push_subject?: unknown;
  push_audience?: unknown;
  push_token_hash?: unknown;
  compiler_repo?: unknown;
  compiler_path?: unknown;
  registry_id?: unknown;
  registry_version?: unknown;
}

interface ProjectRow {
  slug: string;
  source_kind: string;
  push_subject: string | null;
  push_audience: string | null;
  push_token_hash: string | null;
  compiler_repo: string | null;
  compiler_path: string | null;
  registry_id: string | number | null;
  registry_version: string | number | null;
}

const PROJECT_FIELDS = [
  'source_kind',
  'push_subject',
  'push_audience',
  'push_token_hash',
  'compiler_repo',
  'compiler_path',
  'registry_id',
  'registry_version',
] as const;

const textField = (value: unknown, field: string): string | null => {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new ProjectError(400, `${field} must be a string or null`);
  return value;
};

const scalarField = (value: unknown, field: string): string | number | null => {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' && typeof value !== 'number') {
    throw new ProjectError(400, `${field} must be a string, a number or null`);
  }
  return value;
};

const overlap = (a: string, b: string): boolean =>
  a !== ROOT_SLUG && b !== ROOT_SLUG && (b === a || b.startsWith(`${a}/`) || a.startsWith(`${b}/`));

function validateRows(rows: readonly unknown[]): ProjectRow[] {
  const parsed: ProjectRow[] = [];
  for (const raw of rows) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw new ProjectError(400, 'expected an object per project row');
    }
    const row = raw as ProjectInput;
    if (typeof row.slug !== 'string' || !SLUG.test(row.slug)) {
      throw new ProjectError(400, `refused project slug ${JSON.stringify(row.slug)}`);
    }
    const sourceKind =
      row.source_kind === undefined || row.source_kind === null ? 'wysiwyg' : textField(row.source_kind, 'source_kind');
    parsed.push({
      slug: row.slug,
      source_kind: sourceKind ?? 'wysiwyg',
      push_subject: textField(row.push_subject, 'push_subject'),
      push_audience: textField(row.push_audience, 'push_audience'),
      push_token_hash: textField(row.push_token_hash, 'push_token_hash'),
      compiler_repo: textField(row.compiler_repo, 'compiler_repo'),
      compiler_path: textField(row.compiler_path, 'compiler_path'),
      registry_id: scalarField(row.registry_id, 'registry_id'),
      registry_version: scalarField(row.registry_version, 'registry_version'),
    });
  }
  for (let i = 0; i < parsed.length; i += 1) {
    for (let j = i + 1; j < parsed.length; j += 1) {
      if (parsed[i].slug === parsed[j].slug) {
        throw new ProjectError(400, `duplicate project slug ${JSON.stringify(parsed[i].slug)}`);
      }
      if (overlap(parsed[i].slug, parsed[j].slug)) {
        throw new ProjectError(
          400,
          `project slug ${JSON.stringify(parsed[j].slug)} overlaps ${JSON.stringify(parsed[i].slug)}`,
        );
      }
    }
  }
  // R1 fix 4: the root project is always part of the projection; a submission
  // that omits it would otherwise try to delete it.
  if (!parsed.some((row) => row.slug === ROOT_SLUG)) {
    throw new ProjectError(400, 'the submission must include the root project');
  }
  return parsed;
}

/**
 * The capture check, as the store's conflict: what the given new slugs would
 * take from other projects, with counts — or null when they take nothing.
 * Called before the projection's batch, and again if the database refuses it.
 */
const CAPTURE_REFUSAL = /a new project cannot take a path that already has pages/;
const captureConflict = async (newSlugs: readonly string[]): Promise<ProjectError | null> => {
  if (newSlugs.length === 0) return null;
  const captured = { pages: 0, revisions: 0, attachments: 0 };
  const capturing: string[] = [];
  for (const slug of newSlugs) {
    const exact = `/${slug}`;
    const prefix = `/${slug}/`;
    const row = await env.DB.prepare(
      `SELECT
         (SELECT count(*) FROM pages p WHERE p.path = ? OR substr(p.path, 1, ?) = ?) AS pages,
         (SELECT count(*) FROM revisions r
            JOIN pages p ON p.id = r.page_id AND p.project_id = r.project_id
           WHERE p.path = ? OR substr(p.path, 1, ?) = ?) AS revisions,
         (SELECT count(*) FROM attachments a
            JOIN pages p ON p.id = a.page_id AND p.project_id = a.project_id
           WHERE p.path = ? OR substr(p.path, 1, ?) = ?) AS attachments`,
    )
      .bind(exact, prefix.length, prefix, exact, prefix.length, prefix, exact, prefix.length, prefix)
      .first<typeof captured>();
    if (row && row.pages + row.revisions + row.attachments > 0) {
      captured.pages += row.pages;
      captured.revisions += row.revisions;
      captured.attachments += row.attachments;
      capturing.push(slug);
    }
  }
  if (capturing.length === 0) return null;
  return new ProjectError(
    409,
    `project slug ${capturing.map((slug) => JSON.stringify(slug)).join(', ')} would capture pages of another project`,
    { counts: captured, slugs: capturing },
  );
};

/**
 * A3: the projection write. Upserts by slug; a stored project absent from the
 * submission is deleted only when it owns no content, otherwise the whole
 * request is refused with a count per table and nothing changes. One
 * `project_project` audit row per changed project, in the same transaction.
 */
export async function applyProjects(reader: Reader, rows: readonly unknown[]): Promise<Project[]> {
  const parsed = validateRows(rows);
  const existing = await listProjects();
  const bySlug = new Map(existing.map((project) => [project.slug, project]));
  const submitted = new Set(parsed.map((row) => row.slug));
  const toDelete = existing.filter((project) => !submitted.has(project.slug));

  // R1 fix 4 (ASSUMPTION): L3 makes the projection row authoritative at the
  // site, so the guard lives here in the store, next to validateRows, not in the
  // route alone — every caller (the route and an in-process control plane) gets
  // it. A new slug that would become the project of pages another project owns
  // would orphan them under the read filter (p.project_id = projectOfPathSql);
  // refuse with counts, nothing changed.
  const newSlugs = parsed.filter((row) => !bySlug.has(row.slug)).map((row) => row.slug);
  const conflict = await captureConflict(newSlugs);
  if (conflict) throw conflict;

  const counts = { pages: 0, revisions: 0, attachments: 0, sync_sources: 0 };
  for (const project of toDelete) {
    const row = await env.DB.prepare(
      `SELECT
         (SELECT count(*) FROM pages WHERE project_id = ?) AS pages,
         (SELECT count(*) FROM revisions WHERE project_id = ?) AS revisions,
         (SELECT count(*) FROM attachments WHERE project_id = ?) AS attachments,
         (SELECT count(*) FROM sync_sources WHERE project_id = ?) AS sync_sources`,
    )
      .bind(project.id, project.id, project.id, project.id)
      .first<typeof counts>();
    if (row) {
      counts.pages += row.pages;
      counts.revisions += row.revisions;
      counts.attachments += row.attachments;
      counts.sync_sources += row.sync_sources;
    }
  }
  const total = counts.pages + counts.revisions + counts.attachments + counts.sync_sources;
  if (total > 0) {
    throw new ProjectError(409, 'a project owns content and cannot be deleted', {
      counts,
      slugs: toDelete.map((project) => project.slug),
    });
  }

  const statements: D1PreparedStatement[] = [];
  const actor = reader.sub ?? 'operator';
  for (const row of parsed) {
    const current = bySlug.get(row.slug);
    const changed =
      current === undefined || PROJECT_FIELDS.some((field) => current[field] !== row[field]);
    if (!changed) continue;
    statements.push(
      env.DB.prepare(
        `INSERT INTO projects (slug, source_kind, push_subject, push_audience, push_token_hash,
           compiler_repo, compiler_path, registry_id, registry_version)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (slug) DO UPDATE SET
           source_kind = excluded.source_kind,
           push_subject = excluded.push_subject,
           push_audience = excluded.push_audience,
           push_token_hash = excluded.push_token_hash,
           compiler_repo = excluded.compiler_repo,
           compiler_path = excluded.compiler_path,
           registry_id = excluded.registry_id,
           registry_version = excluded.registry_version`,
      ).bind(
        row.slug,
        row.source_kind,
        row.push_subject,
        row.push_audience,
        row.push_token_hash,
        row.compiler_repo,
        row.compiler_path,
        row.registry_id,
        row.registry_version,
      ),
      env.DB.prepare(
        `INSERT INTO audit (project_id, actor_sub, action, detail_json)
         VALUES (?, ?, 'project_project', ?)`,
      ).bind(current?.id ?? null, actor, JSON.stringify({ slug: row.slug, action: 'upsert' })),
    );
  }
  for (const project of toDelete) {
    statements.push(
      env.DB.prepare(`DELETE FROM projects WHERE id = ?`).bind(project.id),
      env.DB.prepare(
        `INSERT INTO audit (project_id, actor_sub, action, detail_json)
         VALUES (NULL, ?, 'project_project', ?)`,
      ).bind(actor, JSON.stringify({ slug: project.slug, action: 'delete' })),
    );
  }
  if (statements.length > 0) {
    try {
      await env.DB.batch(statements);
    } catch (error) {
      // The database holds the same rule (0011's projects_no_capture_insert): a
      // page that lands under a new slug between the check above and this batch
      // is refused there. Answer as the check would — the same conflict, with
      // its counts — and let any other failure propagate.
      if (error instanceof Error && CAPTURE_REFUSAL.test(error.message)) {
        throw (await captureConflict(newSlugs)) ?? error;
      }
      throw error;
    }
  }
  return listProjects();
}
