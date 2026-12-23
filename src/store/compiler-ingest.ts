/**
 * C1 — the compiler ingest (design v0.8 §8.2, O10, L15, L17; K1, K12, K18).
 * The one door a compiled batch enters the site through: validate every entry
 * before one write, then one D1 batch of four statements per page (page,
 * revision, `compile_import` audit, pointer), capped at `MAX_COMPILE_PAGES =
 * MAX_IMPORT = 50`. Any refusal writes nothing (K18).
 *
 * The batch names its project; every derived page path must be the one the
 * longest-prefix rule assigns to that project (L10, §4.2's namespace rule).
 * Page paths are source-relative and prefixed with the project's slug (the
 * root project's prefix is empty).
 */
import { env } from 'cloudflare:workers';

import type { CompileBatch } from '../compiler';
import {
  byteLength,
  canonicalPath,
  hasPercentEscape,
  normalizePrefix,
  pagePathFromRel,
  resolveLevel,
} from '../sync/content';
import { MAX_IMPORT } from './import';
import { canWrite } from './pages';
import { listProjects, matchProject, ROOT_SLUG } from './projects';
import type { Reader } from './types';
import { MAX_BODY, MAX_DESCRIPTION, MAX_ORDER, MAX_TITLE } from './write';

/** §8.2 / L15: the compile's cap is the import's. */
export const MAX_COMPILE_PAGES = MAX_IMPORT;

/** §8.2: the batch transport is capped at 8 MB, checked before a parse. */
export const MAX_COMPILE_BATCH_BYTES = 8 * 1024 * 1024;

export class CompileError extends Error {
  constructor(
    message: string,
    readonly status: 400 = 400,
  ) {
    super(message);
    this.name = 'CompileError';
  }
}

export interface CompileIngestResult {
  pages: number;
  revisions: number;
  auditIds: number[];
}

interface Target {
  path: string;
  putPath: string;
  projectId: number;
  title: string;
  body_md: string;
  level: number;
  order: number;
  description: string;
  draft: boolean;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Validate the whole batch, then write it in one transaction. Throws
 * `CompileError` on any malformed field, cap overflow, duplicate derived page
 * path, invalid level, or a project that does not own a derived path — with
 * nothing written.
 */
export async function compileImport(reader: Reader, batch: unknown): Promise<CompileIngestResult> {
  if (!canWrite(reader)) throw new CompileError('compile ingest needs page:write');
  if (!isObject(batch)) throw new CompileError('expected a JSON object');
  const input = batch as unknown as Partial<Record<keyof CompileBatch, unknown>>;
  // F7: attachments in a compile batch are refused until a slice owns them.
  const files = (batch as Record<string, unknown>).files;
  if (files !== undefined && (!Array.isArray(files) || files.length > 0)) {
    throw new CompileError('compile batches do not carry files yet');
  }
  const projectSlug = input.project;
  if (typeof projectSlug !== 'string' || projectSlug === '') throw new CompileError('project is required');
  const sourceCommit = input.source_commit;
  if (typeof sourceCommit !== 'string' || sourceCommit === '') {
    throw new CompileError('source_commit is required');
  }
  if (!/^[0-9a-f]{7,64}$/i.test(sourceCommit)) {
    throw new CompileError('source_commit must be 7-64 hex characters');
  }
  const compilerSha = input.compiler_sha256;
  if (typeof compilerSha !== 'string' || compilerSha === '') {
    throw new CompileError('compiler_sha256 is required');
  }
  if (!/^[0-9a-f]{64}$/i.test(compilerSha)) {
    throw new CompileError('compiler_sha256 must be 64 hex characters');
  }
  if (!Array.isArray(input.pages)) throw new CompileError('expected an array of pages');
  const pages = input.pages as unknown[];
  if (pages.length === 0) throw new CompileError('nothing to import');
  if (pages.length > MAX_COMPILE_PAGES) {
    throw new CompileError(`at most ${MAX_COMPILE_PAGES} pages per compile`);
  }

  const projects = await listProjects();
  const project = projects.find((row) => row.slug === projectSlug);
  if (!project) throw new CompileError(`no project ${JSON.stringify(projectSlug)}`);
  const prefix = normalizePrefix(project.slug === ROOT_SLUG ? '' : project.slug);

  const seen = new Set<string>();
  const targets: Target[] = [];
  for (const raw of pages) {
    if (!isObject(raw)) throw new CompileError('expected an object per page');
    const putPath = raw.path;
    if (typeof putPath !== 'string' || putPath === '' || !putPath.endsWith('.md')) {
      throw new CompileError(`bad page path: ${String(putPath)}`);
    }
    if (hasPercentEscape(putPath)) throw new CompileError(`non-canonical path: ${putPath}`);
    const derived = pagePathFromRel(putPath);
    if (derived === '' || canonicalPath(derived) !== derived) {
      throw new CompileError(`non-canonical path: ${putPath}`);
    }
    const path = prefix === '' ? derived : canonicalPath(`/${prefix}${derived.slice(1)}`);
    if (path === '' || matchProject(projects, path)?.id !== project.id) {
      throw new CompileError(`path ${putPath} is outside project ${project.slug}`);
    }
    if (seen.has(path)) throw new CompileError(`duplicate page path: ${path}`);
    seen.add(path);

    const title = raw.title;
    if (typeof title !== 'string' || title.trim() === '') {
      throw new CompileError(`title is required: ${putPath}`);
    }
    if (title.length > MAX_TITLE) {
      throw new CompileError(`title over ${MAX_TITLE} characters: ${putPath}`);
    }
    const body = raw.body_md;
    if (typeof body !== 'string' || byteLength(body) > MAX_BODY) {
      throw new CompileError(`body over 1 MB or not text: ${putPath}`);
    }
    const rawLevel = raw.level;
    if (rawLevel !== undefined && typeof rawLevel !== 'number') {
      throw new CompileError(`invalid level: ${putPath}`);
    }
    const level = resolveLevel(rawLevel === undefined ? null : rawLevel);
    if (level === null || level > reader.clearance) throw new CompileError(`level out of range: ${putPath}`);
    const rawOrder = raw.order;
    if (
      rawOrder !== undefined &&
      (typeof rawOrder !== 'number' || !Number.isInteger(rawOrder) || rawOrder < 0 || rawOrder > MAX_ORDER)
    ) {
      throw new CompileError(`invalid order: ${putPath}`);
    }
    const rawDescription = raw.description;
    if (rawDescription !== undefined && typeof rawDescription !== 'string') {
      throw new CompileError(`invalid description: ${putPath}`);
    }
    if (typeof rawDescription === 'string' && rawDescription.length > MAX_DESCRIPTION) {
      throw new CompileError(`description over ${MAX_DESCRIPTION} characters: ${putPath}`);
    }
    const rawDraft = raw.draft;
    if (rawDraft !== undefined && typeof rawDraft !== 'boolean') {
      throw new CompileError(`invalid draft: ${putPath}`);
    }
    targets.push({
      path,
      putPath,
      projectId: project.id,
      title,
      body_md: body,
      level,
      order: rawOrder === undefined ? 0 : rawOrder,
      description: typeof rawDescription === 'string' ? rawDescription : '',
      draft: rawDraft === true,
    });
  }

  const actor = reader.sub ?? 'operator';
  const statements: D1PreparedStatement[] = [];
  for (const target of targets) {
    const detail = JSON.stringify({
      path: target.path,
      originPath: target.putPath,
      source_commit: sourceCommit,
      compiler_sha256: compilerSha,
    });
    statements.push(
      env.DB.prepare(
        `INSERT INTO pages (project_id, path, title, "order", status, source, origin_path)
         VALUES (?, ?, '', ?, 'draft', 'web', ?)
         ON CONFLICT (project_id, path) DO NOTHING`,
      ).bind(target.projectId, target.path, target.order, target.putPath),
      env.DB.prepare(
        `INSERT INTO revisions (project_id, page_id, base_revision_id, body_md, title, level, description, author_sub, author_name)
         SELECT p.project_id, p.id, p.head_revision_id, ?, ?, ?, ?, ?, ?
         FROM pages p WHERE p.project_id = ? AND p.path = ?`,
      ).bind(
        target.body_md,
        target.title,
        target.level,
        target.description,
        actor,
        'Compiler',
        target.projectId,
        target.path,
      ),
      // K12, inside the same transaction. D1 does not carry `last_insert_rowid()`
      // across batch statements, so the new revision is this page's newest one;
      // the published level is read before the update below moves it.
      env.DB.prepare(
        `INSERT INTO audit (project_id, actor_sub, action, page_id, revision_id, from_level, to_level, detail_json)
         SELECT p.project_id, ?, 'compile_import', p.id,
                (SELECT max(id) FROM revisions x WHERE x.page_id = p.id AND x.project_id = p.project_id),
                r.level, ?, ?
         FROM pages p
         LEFT JOIN revisions r ON r.id = p.published_revision_id AND r.project_id = p.project_id
         WHERE p.project_id = ? AND p.path = ?`,
      ).bind(actor, target.level, detail, target.projectId, target.path),
      // A D1 batch is one transaction, so this page's newest revision is the one inserted above.
      env.DB.prepare(
        target.draft
          ? `UPDATE pages
             SET head_revision_id = (SELECT max(id) FROM revisions WHERE page_id = pages.id AND project_id = pages.project_id),
                 "order" = ?, origin_path = CASE WHEN source = 'web' THEN ? ELSE origin_path END,
                 status = 'draft', updated_at = datetime('now')
             WHERE project_id = ? AND path = ?`
          : `UPDATE pages
             SET head_revision_id = (SELECT max(id) FROM revisions WHERE page_id = pages.id AND project_id = pages.project_id),
                 published_revision_id = (SELECT max(id) FROM revisions WHERE page_id = pages.id AND project_id = pages.project_id),
                 title = ?, "order" = ?, origin_path = CASE WHEN source = 'web' THEN ? ELSE origin_path END,
                 status = 'published', updated_at = datetime('now')
             WHERE project_id = ? AND path = ?`,
      ).bind(
        ...(target.draft
          ? [target.order, target.putPath, target.projectId, target.path]
          : [target.title, target.order, target.putPath, target.projectId, target.path]),
      ),
    );
  }

  const results = await env.DB.batch(statements);
  const auditIds = targets.map((_, index) => results[index * 4 + 2].meta.last_row_id);
  return { pages: targets.length, revisions: targets.length, auditIds };
}
