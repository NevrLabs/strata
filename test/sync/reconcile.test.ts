import { describe, expect, it } from 'vitest';

import { TOP_LEVEL } from '../../src/levels';
import { reconcileSource } from '../../src/sync/reconcile';
import { listAudit } from '../../src/store/audit';
import { importPages } from '../../src/store/import';
import { getPage } from '../../src/store/pages';
import { listRevisions } from '../../src/store/revisions';
import { listRepoPages, MAX_SYNC_BATCH } from '../../src/store/sync';
import { systemReader } from '../../src/store/types';
import { operator, readerAt } from '../store/fixtures';
import { readSyncSource, seedSyncSource } from './db';
import { doc, githubMock, type MockFile } from './github';

/** A throwaway RSA key so `jose` can sign the App JWT; see test/sync/key note. */
const TEST_PRIVATE_KEY = `-----BEGIN PRIVATE KEY-----
MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQCK6eJGRkImgCzV
UUKHeW3i7O6Py8UDb2fq0iOsBAp6umB5P1Rdq+5YBW4dO+CiNOwY/qrEVflH2S4V
OSx3jGUH/6X0SQA6Q24FQEzQHyI5NZ9VLfMFsy+NURMIcq3AqenWpoYLZHCd1xc2
k6oPvLUs0Q6qTMFRpitJqeKEizkyA0UX+wKlFtMUjoAKVeqmBiWyyA79iVL4qQHf
0tMVbEFK2Fk7KRZvsEeO6D+/IQEv4LYAJM736uID/lCVfydhxD7lBw/ihM1ayoQ/
jPtaFKfosiKXaeyQBPpnGeKFgkCKz0dbmfZsjYZXRTJNLsBzaOgGBaU+Z8YR+zFO
AIf7s8HdAgMBAAECggEAAJSH3PVHExcAUx5PUF8tjpcsYnQYm73iA93ideTUm9RB
FxTquWHMLpipZEJpfd4hFToBnvMJtIE1n5wpEXoIAOe7FRQ1tE5pbd0YQKx2byF2
11s8l8vGQJ2rEpeBe40orGrui9l0AA1/S8cmqDtxRTADb/CnxDtyFHndzye7KeEf
3BiAreObzdcPvyK5/C0nCfR7o8Ze+PXZz79E05hLtTLuMTSBlRuC3cgOHjMw62cY
HsGqobAStwxW0m20Xx62Izwz5R8p3FxU+bA22LbQcj9iaWlSYgQqKGKcrTn77mZ0
W57VeAqqUVZjsyA7C5boJ9PSPonCCQqRSSUa5pFMXQKBgQC+eWp8HHDdIknOixIw
c39pUEegGXiX7xmdHpXOAHc/uMRJa8EmZGGFsdVIzd01RxlRuQJ8/q/3gBdrErHE
WBof0qwW90ZqDPOLdC4XMgVEqkBlOXx98B4iwuSH+9QsWFdpfkqyVipYS8rbyGCp
tP70JeU6AgyI3nR6FqdXtabvcwKBgQC6s6ar6r/BEYMPhENxw8jZ9O5R6ZTrnWhp
d4jVLA24KNHjpGl/KCCddKfudO3l4XRDAQVOEj9itRQqFehFRjUPkAn+vK6h/B+w
7qW5X2LmHoyriIRz63vkeb4uOPjAF2khC+RlMTa3sTQpD3SSMX4r0CoLVdxcVj8T
pgVmUDyVbwKBgEjt6jStGxXAXCwmGYfNoTosj9AgEIlz9gWvwUIH8aDHWPiXtnPB
uYlcJsLid9E/cNVWljpPtgZ41/6aQNBhv1bx7gw5D4/pd5KsoD0nXNcGrPNVCHKb
7p32q1PZu0pjZMyym10fGsWF950hYsl30Kqgm90TDcOWEVjxtY8isVE7AoGAc2y/
3UdbV3yBH2Ww4LOfCAjiEegr9mKxe4q4ILqEnNc3s9ogksl3KIFHlSfbMCTrYMVP
x02GvHqgxcgXekSGZ2GwnDmAaYra+OMBuBIdrZEzfJUA9j2esckGZ8M3HmMazqBw
ipMbdgNq8PuqIPvSOjoO1EU34Co+AuLAMdnnKqcCgYEAjZuiAdI77ZIS2eelYee/
LEbCrWgE2yEzWwGz9QIZlsxOLQlopkeSZk4SAIjHe/njAOpdvklrX44EEkQwCzu8
xnauvTgHAGV3/rZWvWBBokTpYG46jSgjHetHXT3MtGUlys2mXt9oay6LSiQhWEpA
mz6/lcNVwMafvmcufgkP6lA=
-----END PRIVATE KEY-----`;

const cfg = { appId: '123456', privateKey: TEST_PRIVATE_KEY, installationId: '42' };

const reconcile = async (id: number, mock: ReturnType<typeof githubMock>) =>
  reconcileSource((await readSyncSource(id))!, cfg, mock.fetch);

describe('git sync in (P4)', () => {
  it('converges a 120-file tree over three capped runs, resuming by cursor', async () => {
    const repo = 't/converge';
    const files = Array.from({ length: 120 }, (_, index) =>
      doc(`docs/doc-${String(index).padStart(3, '0')}.md`, 1),
    );
    const mock = githubMock(repo, files);
    const id = await seedSyncSource({ repo, path_prefix: 'docs/' });

    await reconcile(id, mock);
    expect((await readSyncSource(id))!.cursor).not.toBeNull();
    expect((await readSyncSource(id))!.last_applied_sha).toBeNull();
    expect((await listRepoPages(repo)).length).toBe(MAX_SYNC_BATCH);

    await reconcile(id, mock);
    expect((await readSyncSource(id))!.last_applied_sha).toBeNull();
    expect((await listRepoPages(repo)).length).toBe(2 * MAX_SYNC_BATCH);

    await reconcile(id, mock);
    const done = (await readSyncSource(id))!;
    expect(done.cursor).toBeNull();
    expect(done.last_applied_sha).toBe('head-sha');
    expect((await listRepoPages(repo)).length).toBe(120);
  });

  it('archives a repo page whose file left the tree', async () => {
    const repo = 't/delete';
    const mock = githubMock(repo, [doc('docs/a.md', 1), doc('docs/b.md', 1)]);
    const id = await seedSyncSource({ repo, path_prefix: 'docs/' });

    await reconcile(id, mock);
    expect((await listRepoPages(repo)).every((page) => page.status === 'published')).toBe(true);

    mock.setFiles([doc('docs/a.md', 1)]);
    await reconcile(id, mock);

    const pages = await listRepoPages(repo);
    expect(pages.find((page) => page.origin_path === 'docs/a.md')!.status).toBe('published');
    expect(pages.find((page) => page.origin_path === 'docs/b.md')!.status).toBe('archived');
  });

  it('never overwrites a web page at the same path (K14)', async () => {
    const repo = 't/web';
    await importPages(operator(), [{ path: '/guide', title: 'Web Guide', level: 1, body_md: 'WEB CONTENT' }]);
    const mock = githubMock(repo, [doc('docs/guide.md', 1, 'Repo Guide')]);
    const id = await seedSyncSource({ repo, path_prefix: 'docs/' });

    await reconcile(id, mock);

    expect((await getPage(operator(), '/guide'))?.body_md).toBe('WEB CONTENT');
    const conflicts = (await listAudit(operator(), 200)).filter((entry) => entry.action === 'sync_conflict');
    expect(conflicts.length).toBe(1);
  });

  it('applies frontmatter levels', async () => {
    const repo = 't/levels';
    const mock = githubMock(repo, [doc('docs/low.md', 1), doc('docs/high.md', 3)]);
    const id = await seedSyncSource({ repo, path_prefix: 'docs/' });

    await reconcile(id, mock);

    expect((await getPage(readerAt(1), '/low'))?.level).toBe(1);
    expect((await getPage(readerAt(3), '/high'))?.level).toBe(3);
    expect(await getPage(readerAt(2), '/high')).toBeNull();
  });

  it('falls back to the top level when frontmatter level is missing', async () => {
    const repo = 't/missing';
    const file: MockFile = { path: 'docs/secret.md', content: '---\ntitle: Secret\n---\n# Secret\n\nno level here\n' };
    const mock = githubMock(repo, [file]);
    const id = await seedSyncSource({ repo, path_prefix: 'docs/' });

    await reconcile(id, mock);

    expect((await getPage(systemReader, '/secret'))?.level).toBe(TOP_LEVEL);
    expect(await getPage(readerAt(TOP_LEVEL - 1), '/secret')).toBeNull();
  });

  it('writes no new revision for an unchanged blob', async () => {
    const repo = 't/unchanged';
    const mock = githubMock(repo, [doc('docs/unchanged.md', 1)]);
    const id = await seedSyncSource({ repo, path_prefix: 'docs/' });

    await reconcile(id, mock);
    const page = (await getPage(systemReader, '/unchanged'))!;
    expect((await listRevisions(systemReader, page.id)).length).toBe(1);

    await reconcile(id, mock);
    expect((await listRevisions(systemReader, page.id)).length).toBe(1);
  });

  it('rejects a body over 1 MB and audits sync_error', async () => {
    const repo = 't/big';
    const big: MockFile = {
      path: 'docs/big.md',
      content: `---\ntitle: Big\nlevel: 1\n---\n${'x'.repeat(1_048_577)}`,
    };
    const mock = githubMock(repo, [big]);
    const id = await seedSyncSource({ repo, path_prefix: 'docs/' });

    await reconcile(id, mock);

    expect(await getPage(systemReader, '/big')).toBeNull();
    const errors = (await listAudit(systemReader, 200)).filter((entry) => entry.action === 'sync_error');
    expect(errors.length).toBe(1);
  });
});
