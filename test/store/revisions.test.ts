import { describe, expect, it } from 'vitest';

import { getPage } from '../../src/store/pages';
import { getDiff, getRevision, listRevisions } from '../../src/store/revisions';
import { anonymousReader } from '../../src/store/types';
import { archive } from '../archive';
import { readerAt, seed, writer } from './fixtures';

describe('revisions and diffs (§2, K2)', () => {
  it('shows only the published revision to a reader without page:write', async () => {
    await seed();
    const page = await getPage(anonymousReader, '/');
    const revisions = await listRevisions(anonymousReader, page!.id);

    expect(revisions).toHaveLength(1);
    expect((await getRevision(anonymousReader, page!.revision_id))?.id).toBe(page!.revision_id);

    // A level-2 revision is invisible to a level-1 reader, exactly like a missing id.
    const internal = await getPage(readerAt(2), '/internal');
    expect(await getRevision(anonymousReader, internal!.revision_id)).toBeNull();
    expect(await getRevision(anonymousReader, 999_999)).toBeNull();
  });

  it('gives a writer the unpublished revisions, newest first', async () => {
    await seed();
    const draft = await getPage(writer(1), '/draft');
    const revisions = await listRevisions(writer(1), draft!.id);

    expect(revisions.length).toBeGreaterThanOrEqual(1);
    expect(revisions[0].id).toBe(draft!.revision_id);
    expect(await listRevisions(anonymousReader, draft!.id)).toEqual([]);
  });

  it('needs both sides visible for a diff', async () => {
    await seed();
    const welcome = await getPage(anonymousReader, '/');
    const internal = await getPage(readerAt(2), '/internal');

    expect(await getDiff(anonymousReader, welcome!.revision_id, internal!.revision_id)).toBeNull();
    expect(await getDiff(readerAt(2), welcome!.revision_id, internal!.revision_id)).toBeNull();
    expect(await getDiff(anonymousReader, welcome!.revision_id, 999_999)).toBeNull();
  });

  it('hides every revision of an archived page, from writers too (F5)', async () => {
    await seed();
    const internal = await getPage(readerAt(2), '/internal');
    await archive('/internal');

    expect(await getRevision(readerAt(2), internal!.revision_id)).toBeNull();
    expect(await getRevision(writer(4), internal!.revision_id)).toBeNull();
    expect(await listRevisions(writer(4), internal!.id)).toEqual([]);
  });
});
