/**
 * N3 — `POST /_strata/admin/upload` (design v0.8 §6.4; K2, K8, K12, K14, K18's upload twin, L10):
 * a plain `.md` upload through the import path — an editor session with `page:write`,
 * same-origin, all-or-nothing, one `source_upload` row in the same batch.
 */
import { describe, expect, it } from 'vitest';

import { POST } from '../../src/plugin/routes/admin-upload';
import { listAudit } from '../../src/store/audit';
import { getPage } from '../../src/store/pages';
import { applyProjects, listProjects } from '../../src/store/projects';
import { anonymousReader, type Reader } from '../../src/store/types';
import { failAuditInserts } from '../archive';
import { operator, readerAt, writer } from '../store/fixtures';
import { rejection } from '../sync/fake-registry';
import { fakeContext } from './context';

const ORIGIN = { origin: 'https://strata.test' };
const UPLOAD = 'https://strata.test/_strata/admin/upload';

const file = (name: string, content: string): File => new File([content], name, { type: 'text/markdown' });
const doc = (title: string, level?: number): string =>
  `---\ntitle: ${title}\n${level === undefined ? '' : `level: ${level}\n`}---\nbody of ${title}\n`;

const upload = async (
  files: File[],
  options: { project?: string; reader?: Reader; headers?: Record<string, string> } = {},
): Promise<Response> => {
  const form = new FormData();
  if (options.project !== undefined) form.append('project', options.project);
  for (const entry of files) form.append('files', entry);
  const { context } = fakeContext({
    reader: options.reader ?? writer(2),
    method: 'POST',
    url: UPLOAD,
    form,
    headers: options.headers ?? ORIGIN,
  });
  return POST(context);
};

const rowsOf = async (action: string) => (await listAudit(operator(), 50)).filter((row) => row.action === action);

describe('N3 — POST /_strata/admin/upload (§6.4)', () => {
  it('K8: a POST from another origin, or without an Origin, is 403 and writes nothing', async () => {
    expect((await upload([file('guide/a.md', doc('A', 1))], { headers: { origin: 'https://evil.test' } })).status).toBe(403);
    expect((await upload([file('guide/a.md', doc('A', 1))], { headers: {} })).status).toBe(403);
    expect(await getPage(operator(), '/guide/a')).toBeNull();
  });

  it('K2: without page:write the route is the one JSON 404, byte for byte as a missing object', async () => {
    for (const reader of [anonymousReader, readerAt(2)]) {
      const response = await upload([file('guide/a.md', doc('A', 1))], { reader });
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: 'not found' });
    }
    expect(await getPage(operator(), '/guide/a')).toBeNull();
  });

  it('n3-upload-imports: plain .md files become published pages, with one source_upload row in the same batch (K12)', async () => {
    // The upload's own row, and the per-page rows the operator import writes — counted from before.
    const uploadsBefore = (await rowsOf('source_upload')).length;
    const importsBefore = (await rowsOf('operator_import')).length;
    const response = await upload([file('guide/a.md', doc('A', 2)), file('guide/b.md', '# No frontmatter\n\nbody\n')]);
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ imported: 2 });

    const a = (await getPage(readerAt(2), '/guide/a'))!;
    expect(a).toMatchObject({ title: 'A', level: 2, status: 'published', project_id: 1 });
    // A missing level is the editor's default for a new page: min(top, the writer's clearance).
    expect(await getPage(readerAt(2), '/guide/b')).toMatchObject({ title: 'b', level: 2, status: 'published' });
    expect(await getPage(anonymousReader, '/guide/a')).toBeNull();

    expect(await rowsOf('source_upload')).toHaveLength(uploadsBefore + 1);
    const uploadRow = (await rowsOf('source_upload'))[0];
    expect(uploadRow).toMatchObject({ actor_sub: 'writer', page_id: null, project_id: null });
    const detail = JSON.parse(uploadRow.detail_json ?? 'null') as { files: number; project: string | null; bytes: number };
    expect(detail).toMatchObject({ files: 2, project: null });
    expect(detail.bytes).toBeGreaterThan(0);
    expect(await rowsOf('operator_import')).toHaveLength(importsBefore + 2);
  });

  it('n3-upload-k18-twin: an invalid second file, or a level the writer cannot grant, writes nothing', async () => {
    const before = (await listAudit(operator(), 50)).length;
    const invalid = await upload([file('ok/c.md', doc('C', 1)), file('bad/d.md', doc('D', 9))]);
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toEqual({ error: 'invalid level in bad/d.md' });
    expect(await getPage(operator(), '/ok/c')).toBeNull();
    expect(await getPage(operator(), '/bad/d')).toBeNull();
    expect((await listAudit(operator(), 50)).length).toBe(before);

    const tooHigh = await upload([file('high.md', doc('High', 3))], { reader: writer(2) });
    expect(tooHigh.status).toBe(400);
    expect(await getPage(operator(), '/high')).toBeNull();
    expect((await listAudit(operator(), 50)).length).toBe(before);
  });

  it('refuses what is not a plain .md path, two files for one page, and the caps: at most 50 files, at most 8 MB', async () => {
    expect((await upload([file('notes.txt', 'x')])).status).toBe(400);
    expect((await upload([file('../escape.md', doc('E', 1))])).status).toBe(400);
    expect((await upload([file('%2e%2e/escape.md', doc('E', 1))])).status).toBe(400);
    const twice = await upload([file('x.md', doc('X', 1)), file('x/index.md', doc('X', 1))]);
    expect(twice.status).toBe(400);
    expect(await twice.json()).toEqual({ error: 'two files for one page: /x' });
    const fiftyOne = Array.from({ length: 51 }, (_, index) => file(`bulk/${index}.md`, doc(`P${index}`, 1)));
    expect((await upload(fiftyOne)).status).toBe(413);
    expect((await upload([file('big.md', 'x'.repeat(8 * 1024 * 1024 + 1))])).status).toBe(413);
    expect((await upload([])).status).toBe(400);
    expect(await getPage(operator(), '/x')).toBeNull();
    expect(await getPage(operator(), '/bulk/0')).toBeNull();
  });

  it('n3-k14-upload-cross-project: a file naming another project than the upload\'s is a sync_conflict — nothing written (K14, L10)', async () => {
    await applyProjects(operator(), [{ slug: 'root' }, { slug: 'x' }]);
    const response = await upload([file('x/y.md', doc('Foreign', 1))], { project: 'root' });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'project "root" does not own /x/y' });
    expect(await getPage(operator(), '/x/y')).toBeNull();
    const conflicts = await rowsOf('sync_conflict');
    expect(conflicts).toHaveLength(1);
    expect(JSON.parse(conflicts[0].detail_json ?? 'null')).toMatchObject({ path: '/x/y', named: 'root', expected: 'x' });
  });

  it('n3-k2-upload-namespace: an uploaded page of another project is invisible below its level — a miss like any miss', async () => {
    await applyProjects(operator(), [{ slug: 'root' }, { slug: 'x' }]);
    const x = (await listProjects()).find((project) => project.slug === 'x')!;
    expect((await upload([file('public.md', doc('Open', 1)), file('x/secret.md', doc('Hidden', 2))])).status).toBe(201);

    expect(await getPage(anonymousReader, '/public')).toMatchObject({ title: 'Open', project_id: 1 });
    // The same null as a path that was never uploaded: nothing tells the two apart (K2).
    expect(await getPage(anonymousReader, '/x/secret')).toBeNull();
    expect(await getPage(anonymousReader, '/x/missing')).toBeNull();
    expect(await getPage(readerAt(2), '/x/secret')).toMatchObject({ title: 'Hidden', project_id: x.id });
  });

  it('n3-audit-source-upload-fails-closed: a failed audit insert refuses the whole upload — no page, no revision, no row', async () => {
    const before = (await listAudit(operator(), 50)).length;
    await failAuditInserts(true);
    try {
      await rejection(upload([file('fails-closed/a.md', doc('A', 1))]));
    } finally {
      await failAuditInserts(false);
    }
    expect(await getPage(operator(), '/fails-closed/a')).toBeNull();
    expect((await listAudit(operator(), 50)).length).toBe(before);
  });
});
