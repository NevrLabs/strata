import { describe, expect, it } from 'vitest';

import { MAX_FETCHES } from '../../src/sync/github';
import { reconcile } from '../../src/sync/reconcile';
import { listRepoPages } from '../../src/store/sync';
import { readSyncSource, seedSyncSource } from './db';
import { doc, githubMock } from './github';
import { cfg } from './key';

describe('one fetch budget per invocation (F7)', () => {
  it('shares the budget across every source, so no tick exceeds the Worker limit', async () => {
    const repo = 't/shared';
    const files = [
      ...Array.from({ length: 30 }, (_, index) => doc(`a/a-${index}.md`, 1)),
      ...Array.from({ length: 30 }, (_, index) => doc(`b/b-${index}.md`, 1)),
    ];
    const mock = githubMock(repo, files);
    const first = await seedSyncSource({ repo, path_prefix: 'a/' });
    const second = await seedSyncSource({ repo, path_prefix: 'b/' });

    await reconcile(cfg, mock.fetch);
    const { token, ref, tree, blob } = mock.counts;
    expect(token + ref + tree + blob).toBe(MAX_FETCHES);
    expect((await listRepoPages(first)).length).toBe(30);
    expect((await readSyncSource(first))!.last_applied_sha).toBe('head-sha');
    // The budget ran out inside the second source: it caps and resumes next tick.
    expect((await readSyncSource(second))!.cursor).not.toBeNull();

    await reconcile(cfg, mock.fetch);
    expect((await listRepoPages(second)).length).toBe(30);
    expect((await readSyncSource(second))!.last_applied_sha).toBe('head-sha');
  });
});
