import { describe, expect, it } from 'vitest';

import { diffFor, lineDiff } from '../../src/plugin/diff';
import { diffView } from '../../src/plugin/reads';
import { listAudit } from '../../src/store/audit';
import { getPage } from '../../src/store/pages';
import { listRevisions } from '../../src/store/revisions';
import { anonymousReader } from '../../src/store/types';
import { saveRevision } from '../../src/store/write';
import { operator, seed, writer } from '../store/fixtures';
import { fakeContext } from '../http/context';

describe('line diff (§6)', () => {
  it('marks added, removed and unchanged lines', () => {
    const lines = lineDiff('a\nb\nc', 'a\nc\nd');
    expect(lines.map((line) => `${line.kind}:${line.text}`)).toEqual(['equal:a', 'remove:b', 'equal:c', 'add:d']);
  });

  it('is empty for an unchanged body', () => {
    expect(lineDiff('same', 'same')).toEqual([{ kind: 'equal', text: 'same' }]);
  });

  it('trims the common edges before building the table (§6, F6)', () => {
    const shared = Array.from({ length: 2000 }, (_, index) => `line ${index}`).join('\n');
    const lines = lineDiff(`${shared}\nold`, `${shared}\nnew`);

    // 2000×2000 lines would be over the cell cap; trimming makes it a 1×1 table.
    expect(lines.some((line) => line.text.startsWith('diff omitted'))).toBe(false);
    expect(lines.filter((line) => line.kind !== 'equal')).toEqual([
      { kind: 'remove', text: 'old' },
      { kind: 'add', text: 'new' },
    ]);
    expect(lines.filter((line) => line.kind === 'equal')).toHaveLength(2000);
  });

  it('caps the changed middle by product, not by side (§6, F6)', () => {
    const before = Array.from({ length: 1500 }, (_, index) => `a${index}`).join('\n');
    const after = Array.from({ length: 1500 }, (_, index) => `b${index}`).join('\n');
    const lines = lineDiff(before, after);

    expect(lines).toHaveLength(1);
    expect(lines[0].text).toMatch(/diff omitted: 1500×1500/);
  });
});

describe('diff route data (§2, K2)', () => {
  it('needs both revisions visible and from the same page', async () => {
    await seed();
    const page = await getPage(anonymousReader, '/public');
    const base = await listRevisions(writer(1), page!.id);
    const head = await saveRevision(writer(1), {
      path: '/public',
      title: 'Public',
      level: 1,
      order: 1,
      description: '',
      body_md: 'A public page.\n\nAn extra line.',
      base_revision_id: page!.revision_id,
    });

    // The published revision is visible to a reader; the unpublished head is not.
    expect(base).toHaveLength(1);
    expect(await diffFor(anonymousReader, String(page!.revision_id), String(head.revision_id))).toBeNull();
    // For a writer both sides are visible, so the diff renders.
    const view = await diffFor(writer(1), String(page!.revision_id), String(head.revision_id));
    expect(view?.lines.filter((line) => line.kind === 'add').map((line) => line.text)).toEqual([
      '',
      'An extra line.',
    ]);

    // A hidden side and a missing side are the same null (K2).
    expect(await diffFor(anonymousReader, String(page!.revision_id), '999999')).toBeNull();
    expect(await diffFor(anonymousReader, '1e2', String(page!.revision_id))).toBeNull();
  });

  it('refuses two revisions of different pages', async () => {
    await seed();
    const welcome = await getPage(anonymousReader, '/');
    const internal = await getPage(operator(), '/internal');
    expect(await diffFor(operator(), String(welcome!.revision_id), String(internal!.revision_id))).toBeNull();
  });

  it('answers a revision diffed against itself with the one 404 (F6)', async () => {
    await seed();
    const page = await getPage(anonymousReader, '/public');
    expect(await diffFor(operator(), String(page!.revision_id), String(page!.revision_id))).toBeNull();
  });

  it('renders two revisions with the same body, e.g. a title-only save (R2-P3 N3)', async () => {
    await seed();
    const page = await getPage(anonymousReader, '/public');
    const head = await saveRevision(writer(1), {
      path: '/public',
      title: 'Public, renamed',
      level: 1,
      order: 1,
      description: '',
      body_md: page!.body_md,
      base_revision_id: page!.revision_id,
    });
    const view = await diffFor(writer(1), String(page!.revision_id), String(head.revision_id));
    expect(view).not.toBeNull();
    expect(view!.lines.every((line) => line.kind === 'equal')).toBe(true);
  });
});

describe('diff page read audit (K12, F4)', () => {
  it('audits each top-level side once, and nothing for a lower level', async () => {
    await seed();
    const reads = async () => (await listAudit(operator(), 500)).filter((row) => row.action === 'read').length;
    const { context } = fakeContext({ reader: operator(), url: 'https://strata.test/_strata/diff' });

    // Both sides are level 1: a diff below the top level writes no audit row.
    const publicPage = await getPage(anonymousReader, '/public');
    const next = await saveRevision(writer(1), {
      path: '/public',
      title: 'Public',
      level: 1,
      order: 1,
      description: '',
      body_md: 'A public page.\n\nSecond line.',
      base_revision_id: publicPage!.revision_id,
    });
    const low = await diffView(context.locals, 'GET', String(publicPage!.revision_id), String(next.revision_id));
    expect(low).not.toBeNull();
    const start = await reads();
    expect((await diffView(context.locals, 'GET', String(publicPage!.revision_id), String(next.revision_id)))).not.toBeNull();
    expect(await reads()).toBe(start);

    // /secret is level 4: each side is a top-level read.
    const secret = await getPage(operator(), '/secret');
    const raised = await saveRevision(operator(), {
      path: '/secret',
      title: 'Secret',
      level: 4,
      order: 3,
      description: '',
      body_md: 'Top secret page. v2',
      base_revision_id: secret!.revision_id,
    });
    expect(
      await diffView(context.locals, 'GET', String(secret!.revision_id), String(raised.revision_id)),
    ).not.toBeNull();
    expect(await reads()).toBe(start + 2);
  });
});
