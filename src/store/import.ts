import { env } from 'cloudflare:workers';

import { TOP_LEVEL } from '../levels';
import { canWrite } from './pages';
import { canonicalPath } from './paths';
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
}

/**
 * §6 operator import (K15): each entry becomes a revision and the page's new
 * published head. `reader` is the operator, so the store still owns the
 * permission and level checks. Every entry is validated before anything is
 * written, and the whole batch (pages, revisions, audit rows) is one D1 batch,
 * so a failure leaves nothing behind and every write has its audit row.
 */
export async function importPages(reader: Reader, entries: readonly ImportEntry[]): Promise<number[]> {
  if (!canWrite(reader)) throw new ImportError('import needs page:write');
  if (entries.length === 0) throw new ImportError('nothing to import');
  if (entries.length > MAX_IMPORT) throw new ImportError(`at most ${MAX_IMPORT} revisions per batch`);

  const bytes = new TextEncoder();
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
  }

  const statements: D1PreparedStatement[] = [];
  for (const entry of entries) {
    const order = Number.isInteger(entry.order) ? (entry.order as number) : 0;
    statements.push(
      env.DB.prepare(
        `INSERT INTO pages (path, title, "order", status, source) VALUES (?, '', ?, 'draft', 'web')
         ON CONFLICT (path) DO NOTHING`,
      ).bind(entry.path, order),
      env.DB.prepare(
        `INSERT INTO revisions (page_id, base_revision_id, body_md, title, level, author_sub, author_name)
         SELECT p.id, p.head_revision_id, ?, ?, ?, ?, ? FROM pages p WHERE p.path = ?`,
      ).bind(entry.body_md, entry.title, entry.level, reader.sub ?? 'operator', 'Operator', entry.path),
      // K12, inside the same transaction. D1 does not carry `last_insert_rowid()`
      // across batch statements, so the new revision is this page's newest one;
      // the published level is read before the update below moves it.
      env.DB.prepare(
        `INSERT INTO audit (actor_sub, action, page_id, revision_id, from_level, to_level, detail_json)
         SELECT ?, 'operator_import', p.id, (SELECT max(id) FROM revisions WHERE page_id = p.id), r.level, ?, ?
         FROM pages p LEFT JOIN revisions r ON r.id = p.published_revision_id
         WHERE p.path = ?`,
      ).bind(reader.sub ?? 'anonymous', entry.level, JSON.stringify({ path: entry.path }), entry.path),
      // A D1 batch is one transaction, so this page's newest revision is the one inserted above.
      env.DB.prepare(
        entry.draft
          ? `UPDATE pages
             SET head_revision_id = (SELECT max(id) FROM revisions WHERE page_id = pages.id),
                 "order" = ?, status = 'draft', updated_at = datetime('now')
             WHERE path = ?`
          : `UPDATE pages
             SET head_revision_id = (SELECT max(id) FROM revisions WHERE page_id = pages.id),
                 published_revision_id = (SELECT max(id) FROM revisions WHERE page_id = pages.id),
                 title = ?, "order" = ?, status = 'published', updated_at = datetime('now')
             WHERE path = ?`,
      ).bind(...(entry.draft ? [order] : [entry.title, order]), entry.path),
    );
  }

  const results = await env.DB.batch(statements);
  return entries.map((_, index) => results[index * 4 + 1].meta.last_row_id);
}
