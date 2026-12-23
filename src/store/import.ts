import { env } from 'cloudflare:workers';

import { TOP_LEVEL } from '../levels';
import { audit, auditStatement } from './audit';
import { canWrite } from './pages';
import { canonicalPath } from './paths';
import { listProjects, matchProject } from './projects';
import type { Reader } from './types';

/** §6: at most 50 revisions per operator batch. */
export const MAX_IMPORT = 50;

const MAX_BODY = 1048576;

export class ImportError extends Error {}

/** K15: the operator secret. Held here so only `src/store/` reads `env`. */
export const operatorToken = (): string | undefined => env.OPERATOR_TOKEN;

/** §6: every operator call runs as this reader, and is audited under it (K12). */
export const operatorReader = (): Reader => ({
  kind: 'system',
  sub: 'operator',
  clearance: TOP_LEVEL,
  perms: ['page:write', 'page:classify', 'space:manage'],
});

const digest = async (value: string): Promise<Uint8Array> =>
  new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));

/** K15: constant-time over fixed-length digests, so neither length nor prefix leaks. */
export async function operatorAuthorised(request: Request): Promise<boolean> {
  const expected = operatorToken();
  if (!expected) return false;

  const header = request.headers.get('authorization') ?? '';
  if (!/^bearer\s/i.test(header)) return false;

  const [a, b] = await Promise.all([digest(header.slice(7).trim()), digest(expected)]);
  let difference = 0;
  for (let index = 0; index < a.length; index += 1) difference |= a[index] ^ b[index];
  return difference === 0;
}

export interface ImportEntry {
  path: string;
  title: string;
  level: number;
  body_md: string;
  order?: number;
  /** Land the revision as the page's unpublished head instead of publishing it. */
  draft?: boolean;
  /** L10: an ingest may name the project it means; a different one is refused. */
  project?: string;
}

/**
 * §6 operator import (K15): each entry becomes a revision and the page's new
 * published head. `reader` is the operator, so the store still owns the
 * permission and level checks. Every entry is validated before anything is
 * written, and the whole batch (pages, revisions, audit rows) is one D1 batch,
 * so a failure leaves nothing behind and every write has its audit row. The
 * project is L10's assignment for the entry's path; an entry that names
 * another project is refused, audited `sync_conflict`, and writes no page.
 *
 * N3 (§6.4, K12): `extra` is one site-level row the caller owes the same transaction —
 * the upload's `source_upload` — appended to the batch, so a failed audit insert refuses
 * the whole import. The operator import passes none: its rows are the per-page ones.
 */
export async function importPages(
  reader: Reader,
  entries: readonly ImportEntry[],
  extra?: { action: string; detail: unknown },
): Promise<number[]> {
  if (!canWrite(reader)) throw new ImportError('import needs page:write');
  if (entries.length === 0) throw new ImportError('nothing to import');
  if (entries.length > MAX_IMPORT) throw new ImportError(`at most ${MAX_IMPORT} revisions per batch`);

  const projects = await listProjects();
  const bytes = new TextEncoder();
  const targets: { entry: ImportEntry; order: number; projectId: number }[] = [];
  for (const entry of entries) {
    if (typeof entry.path !== 'string' || canonicalPath(entry.path) !== entry.path) {
      throw new ImportError(`bad path: ${String(entry.path)}`);
    }
    if (typeof entry.title !== 'string' || entry.title.trim() === '') throw new ImportError('title is required');
    if (!Number.isInteger(entry.level) || entry.level < 1 || entry.level > reader.clearance) {
      throw new ImportError(`level out of range for ${entry.path}`);
    }
    // The schema's CHECK counts bytes, so count bytes here too.
    if (typeof entry.body_md !== 'string' || bytes.encode(entry.body_md).length > MAX_BODY) {
      throw new ImportError(`body over 1 MB or not text: ${entry.path}`);
    }
    const project = matchProject(projects, entry.path);
    if (!project) throw new ImportError(`no project for ${entry.path}`);
    if (entry.project !== undefined && entry.project !== project.slug) {
      await audit(reader, {
        action: 'sync_conflict',
        projectId: project.id,
        detail: { path: entry.path, originPath: entry.path, named: entry.project, expected: project.slug },
      });
      throw new ImportError(`project ${JSON.stringify(entry.project)} does not own ${entry.path}`);
    }
    targets.push({ entry, order: Number.isInteger(entry.order) ? (entry.order as number) : 0, projectId: project.id });
  }

  const statements: D1PreparedStatement[] = [];
  for (const { entry, order, projectId } of targets) {
    statements.push(
      env.DB.prepare(
        `INSERT INTO pages (project_id, path, title, "order", status, source) VALUES (?, ?, '', ?, 'draft', 'web')
         ON CONFLICT (project_id, path) DO NOTHING`,
      ).bind(projectId, entry.path, order),
      env.DB.prepare(
        `INSERT INTO revisions (project_id, page_id, base_revision_id, body_md, title, level, author_sub, author_name)
         SELECT p.project_id, p.id, p.head_revision_id, ?, ?, ?, ?, ?
         FROM pages p WHERE p.project_id = ? AND p.path = ?`,
      ).bind(
        entry.body_md,
        entry.title,
        entry.level,
        reader.sub ?? 'operator',
        'Operator',
        projectId,
        entry.path,
      ),
      // K12, inside the same transaction. D1 does not carry `last_insert_rowid()`
      // across batch statements, so the new revision is this page's newest one;
      // the published level is read before the update below moves it.
      env.DB.prepare(
        `INSERT INTO audit (project_id, actor_sub, action, page_id, revision_id, from_level, to_level, detail_json)
         SELECT p.project_id, ?, 'operator_import', p.id,
                (SELECT max(id) FROM revisions x WHERE x.page_id = p.id AND x.project_id = p.project_id),
                r.level, ?, ?
         FROM pages p
         LEFT JOIN revisions r ON r.id = p.published_revision_id AND r.project_id = p.project_id
         WHERE p.project_id = ? AND p.path = ?`,
      ).bind(reader.sub ?? 'anonymous', entry.level, JSON.stringify({ path: entry.path }), projectId, entry.path),
      // A D1 batch is one transaction, so this page's newest revision is the one inserted above.
      env.DB.prepare(
        entry.draft
          ? `UPDATE pages
             SET head_revision_id = (SELECT max(id) FROM revisions WHERE page_id = pages.id AND project_id = pages.project_id),
                 "order" = ?, status = 'draft', updated_at = datetime('now')
             WHERE project_id = ? AND path = ?`
          : `UPDATE pages
             SET head_revision_id = (SELECT max(id) FROM revisions WHERE page_id = pages.id AND project_id = pages.project_id),
                 published_revision_id = (SELECT max(id) FROM revisions WHERE page_id = pages.id AND project_id = pages.project_id),
                 title = ?, "order" = ?, status = 'published', updated_at = datetime('now')
             WHERE project_id = ? AND path = ?`,
      ).bind(...(entry.draft ? [order, projectId, entry.path] : [entry.title, order, projectId, entry.path])),
    );
  }

  if (extra) statements.push(auditStatement(reader, { action: extra.action, detail: extra.detail }));

  const results = await env.DB.batch(statements);
  return entries.map((_, index) => results[index * 4 + 1].meta.last_row_id);
}
