import { describe, expect, it } from 'vitest';

import { listAudit } from '../../src/store/audit';
import { getPage } from '../../src/store/pages';
import { anonymousReader, type Reader } from '../../src/store/types';
import { editorTarget, publishRevision, saveRevision, WriteError } from '../../src/store/write';
import { operator, readerAt, seed, writer } from '../store/fixtures';

/** A `page:write` + `page:classify` reader, for the classification rules. */
const classifier = (clearance: number): Reader => ({
  kind: 'user',
  sub: 'classifier',
  clearance,
  perms: ['page:write', 'page:classify'],
});

const failure = async (run: Promise<unknown>): Promise<WriteError> => {
  try {
    await run;
  } catch (error) {
    if (error instanceof WriteError) return error;
    throw error;
  }
  throw new Error('expected the write to fail');
};

/** Tests in one file share the ephemeral D1, so each test owns its own path. */
const draft = async (path: string, reader: Reader = writer(1)) => {
  const saved = await saveRevision(reader, {
    path,
    title: 'Work in progress',
    level: 1,
    order: 9,
    description: '',
    body_md: '# WIP',
    base_revision_id: null,
  });
  return saved.revision_id;
};

describe('publish (§6, K9)', () => {
  it('makes a draft visible, caches its title, and audits it (K12)', async () => {
    await seed();
    const revisionId = await draft('/wip-1');

    const published = await publishRevision(writer(1), {
      path: '/wip-1',
      revision_id: revisionId,
      base_published_revision_id: null,
    });

    expect(published.revision_id).toBe(revisionId);
    expect(await getPage(anonymousReader, '/wip-1')).toMatchObject({
      revision_id: revisionId,
      title: 'Work in progress',
      status: 'published',
      level: 1,
    });

    const rows = await listAudit(operator(), 500);
    const marked = rows.filter((row) => row.action === 'publish' && row.page_id === published.page_id);
    expect(marked).toHaveLength(1);
    expect(marked[0]).toMatchObject({ revision_id: revisionId, to_level: 1 });
  });

  it('publishes a newer head over a published page, keeping the CAS base', async () => {
    await seed();
    const before = await getPage(anonymousReader, '/public');
    const target = await editorTarget(writer(1), '/public');
    const saved = await saveRevision(writer(1), {
      path: '/public',
      title: 'Public, second edition',
      level: 1,
      order: 1,
      description: '',
      body_md: 'second edition',
      base_revision_id: target!.head_revision_id,
    });

    await publishRevision(writer(1), {
      path: '/public',
      revision_id: saved.revision_id,
      base_published_revision_id: before!.revision_id,
    });

    expect(await getPage(anonymousReader, '/public')).toMatchObject({
      revision_id: saved.revision_id,
      title: 'Public, second edition',
      body_md: 'second edition',
    });
  });

  it('answers a stale base with 409 and the current head (K9)', async () => {
    await seed();
    const revisionId = await draft('/wip-2');
    await publishRevision(writer(1), { path: '/wip-2', revision_id: revisionId, base_published_revision_id: null });

    const error = await failure(
      publishRevision(writer(1), { path: '/wip-2', revision_id: revisionId, base_published_revision_id: null }),
    );
    expect(error.status).toBe(409);
    expect(error.head?.revision_id).toBe(revisionId);
  });

  it('gives exactly one 200 and one 409 for two concurrent first publishes (K9)', async () => {
    await seed();
    const revisionId = await draft('/wip-3');

    const results = await Promise.allSettled([
      publishRevision(writer(1), { path: '/wip-3', revision_id: revisionId, base_published_revision_id: null }),
      publishRevision(writer(1), { path: '/wip-3', revision_id: revisionId, base_published_revision_id: null }),
    ]);

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect((results.find((result) => result.status === 'rejected') as PromiseRejectedResult).reason.status).toBe(409);
  });

  it('refuses to publish an older, lower-level revision (F3)', async () => {
    await seed();
    const first = await draft('/wip-old');

    // The page is published at level 1, then raised to 3 and published again.
    await publishRevision(writer(1), { path: '/wip-old', revision_id: first, base_published_revision_id: null });
    const raised = await saveRevision(classifier(4), {
      path: '/wip-old',
      title: 'Raised',
      level: 3,
      order: 9,
      description: '',
      body_md: 'raised',
      base_revision_id: first,
    });
    await publishRevision(classifier(4), {
      path: '/wip-old',
      revision_id: raised.revision_id,
      base_published_revision_id: first,
    });

    // Republishing the old level-1 revision would declassify the page.
    const error = await failure(
      publishRevision(writer(3), { path: '/wip-old', revision_id: first, base_published_revision_id: raised.revision_id }),
    );
    expect(error.status).toBe(409);
    expect((await getPage(operator(), '/wip-old'))?.level).toBe(3);
  });

  it('needs page:write and a visible revision (§2, K2)', async () => {
    await seed();
    const revisionId = await draft('/wip-4');
    expect(
      (await failure(publishRevision(readerAt(4), { path: '/wip-4', revision_id: revisionId, base_published_revision_id: null })))
        .status,
    ).toBe(403);

    // A revision of another page, or one above the publisher's clearance, is a miss.
    const secretHead = (await editorTarget(operator(), '/secret'))!.head_revision_id!;
    expect(
      (await failure(publishRevision(writer(1), { path: '/wip-4', revision_id: secretHead, base_published_revision_id: null })))
        .status,
    ).toBe(404);
    // The page itself is hidden from a clearance-2 writer, so it is a miss too (K2).
    expect(
      (await failure(publishRevision(writer(2), { path: '/secret', revision_id: secretHead, base_published_revision_id: null })))
        .status,
    ).toBe(404);
  });
});
