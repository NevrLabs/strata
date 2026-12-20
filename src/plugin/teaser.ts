/**
 * K2 teaser / L7: a direct visit to a restricted page in `teaser` mode. The
 * audit row is awaited inline on every GET and every HEAD; a row that cannot be
 * written refuses the read (the route answers the one 404, never the 403 body).
 */
import { audit } from '../store/audit';
import { getTeaser, type TeaserPage } from '../store/pages';
import type { Reader } from '../store/types';

export type TeaserVisit = { kind: 'miss' } | { kind: 'teaser'; teaser: TeaserPage };

export async function resolveTeaser(reader: Reader, path: string): Promise<TeaserVisit> {
  const teaser = await getTeaser(reader, path);
  if (!teaser) return { kind: 'miss' };
  try {
    await audit(reader, {
      action: 'teaser_view',
      projectId: teaser.project_id,
      pageId: teaser.id,
      revisionId: teaser.revision_id,
      toLevel: teaser.level,
      detail: { kind: reader.kind, path },
    });
  } catch {
    return { kind: 'miss' };
  }
  return { kind: 'teaser', teaser };
}
