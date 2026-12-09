import { describe, expect, it } from 'vitest';

import { listAudit } from '../../src/store/audit';
import { listRepoPages } from '../../src/store/sync';
import { reconcile } from '../../src/sync/reconcile';
import { operator } from '../store/fixtures';
import { seedSyncSource } from './db';
import { doc, githubMock } from './github';
import { cfg } from './key';

// Its own file: `reconcile()` runs every source in the database, and a shared
// file would hand this tick the sources other tests left behind.
describe('fairness between sources (R2-P4 N3)', () => {
  it('a source that exhausts the budget in its tree walk does not starve the next one', async () => {
    const repo = 't/fair';
    // `a/` is 60 directories: the truncated-tree walk needs one request each, more than a tick has.
    const files = [
      ...Array.from({ length: 60 }, (_, index) => doc(`a/dir-${index}/page.md`, 1)),
      ...Array.from({ length: 5 }, (_, index) => doc(`b/page-${index}.md`, 1)),
    ];
    const mock = githubMock(repo, files);
    mock.setTruncated(true);
    const first = await seedSyncSource({ repo, path_prefix: 'a/' });
    const second = await seedSyncSource({ repo, path_prefix: 'b/' });

    // Tick 1: the first source spends everything. It is audited, not only logged.
    await reconcile(cfg, mock.fetch);
    expect((await listRepoPages(first)).length).toBe(0);
    expect((await listRepoPages(second)).length).toBe(0);
    const errors = (await listAudit(operator(), 500)).filter((row) => row.action === 'sync_error');
    expect(errors.map((row) => JSON.parse(row.detail_json!) as { reason: string }).map((detail) => detail.reason)).toEqual([
      'budget exhausted during tree walk',
    ]);

    // Tick 2 starts after the source that already ran, so the second one syncs.
    await reconcile(cfg, mock.fetch);
    expect((await listRepoPages(second)).length).toBe(5);
  });
});
