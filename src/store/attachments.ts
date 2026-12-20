import { env } from 'cloudflare:workers';

import { canWrite } from './pages';
import { projectOfPathSql } from './projects';
import type { Attachment, Reader } from './types';

export interface AttachmentDownload {
  attachment: Attachment;
  body: R2ObjectBody;
}

/**
 * §2: an attachment is visible when its own level ≤ clearance **and** its page is
 * visible (K13), with the project equated on both sides (namespace rule §4.2).
 * The R2 read lives here so no caller can fetch an object without passing the
 * check.
 */
export async function readAttachment(reader: Reader, id: number): Promise<AttachmentDownload | null> {
  const attachment = await env.DB.prepare(
    `SELECT a.id, a.page_id, a.r2_key, a.sniffed_type, a.bytes, a.sha256, a.level
     FROM attachments a
     JOIN pages p ON p.id = a.page_id AND p.project_id = a.project_id
     JOIN revisions r
       ON r.id = CASE p.status
                   WHEN 'published' THEN p.published_revision_id
                   WHEN 'draft' THEN p.head_revision_id
                 END
      AND r.project_id = p.project_id
     WHERE a.id = ? AND a.level <= ? AND r.level <= ? AND (p.status = 'published' OR (p.status = 'draft' AND ? = 1))
       AND p.project_id = ${projectOfPathSql('p')}`,
  )
    .bind(id, reader.clearance, reader.clearance, canWrite(reader) ? 1 : 0)
    .first<Attachment>();

  if (!attachment) return null;
  const body = await env.FILES.get(attachment.r2_key);
  return body ? { attachment, body } : null;
}

/**
 * Records an uploaded object. Its level is fixed here, from the page's head
 * revision at this moment (§4); callers never choose it. The project comes
 * from the page row it reads and is the object key's prefix (§4.2).
 */
export async function createAttachment(
  reader: Reader,
  pageId: number,
  file: { r2Key: string; sniffedType: string; bytes: number; sha256: string },
): Promise<number> {
  if (!canWrite(reader)) throw new Error('attachment write needs page:write');
  const page = await env.DB.prepare(
    `SELECT p.id, p.project_id FROM pages p WHERE p.id = ? AND p.project_id = ${projectOfPathSql('p')}`,
  )
    .bind(pageId)
    .first<{ id: number; project_id: number }>();
  if (!page) throw new Error(`no page ${pageId} for the attachment`);
  const key = `${page.project_id}/${file.r2Key}`;
  const inserted = await env.DB.prepare(
    `INSERT INTO attachments (project_id, page_id, r2_key, sniffed_type, bytes, sha256, level)
     SELECT p.project_id, p.id, ?, ?, ?, ?,
            (SELECT r.level FROM revisions r WHERE r.id = p.head_revision_id AND r.project_id = p.project_id)
     FROM pages p WHERE p.id = ? AND p.project_id = ? AND ? = 1
     RETURNING id`,
  )
    .bind(key, file.sniffedType, file.bytes, file.sha256, pageId, page.project_id, canWrite(reader) ? 1 : 0)
    .first<{ id: number }>();
  if (!inserted) throw new Error(`no page ${pageId} for the attachment`);
  return inserted.id;
}
