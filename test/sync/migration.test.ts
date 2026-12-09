import { describe, expect, it } from 'vitest';

import { listRepoPages, systemReader, upsertRepoPage } from '../../src/store/sync';
import { readSyncSource, replayMigration, seedSyncSource } from './db';

/**
 * R-P7 m8: `0008_push_sync.sql` rebuilds `sync_sources` while `pages` still
 * references it, detaching every child by flipping its `sync_source_id` negative.
 * On an empty database that flip touches nothing, so this is the proof on rows.
 */
describe('migration 0008 on a populated database', () => {
  it('keeps the source and its id, reattaches its page, and leaves no foreign-key violation', async () => {
    const id = await seedSyncSource({ repo: 'acme/docs' });
    const source = { id, repo: 'acme/docs' };
    expect(
      await upsertRepoPage(systemReader, {
        source,
        path: '/kept',
        originPath: 'docs/kept.md',
        blobSha: 'abc',
        title: 'Kept',
        level: 1,
        order: 0,
        body: 'kept body',
      }),
    ).toBe('applied');
    expect((await listRepoPages(id)).map((page) => page.path)).toEqual(['/kept']);

    expect(await replayMigration('0008_push_sync.sql')).toEqual([]);

    expect(await readSyncSource(id)).toMatchObject({ id, repo: 'acme/docs', branch: 'main' });
    expect((await listRepoPages(id)).map((page) => page.path)).toEqual(['/kept']);
  });
});
