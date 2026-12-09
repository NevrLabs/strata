import { describe, expect, it } from 'vitest';

import { diffFor, lineDiff } from '../../src/plugin/diff';
import { getPage } from '../../src/store/pages';
import { listRevisions } from '../../src/store/revisions';
import { anonymousReader } from '../../src/store/types';
import { saveRevision } from '../../src/store/write';
import { operator, seed, writer } from '../store/fixtures';

describe('line diff (§6)', () => {
  it('marks added, removed and unchanged lines', () => {
    const lines = lineDiff('a\nb\nc', 'a\nc\nd');
    expect(lines.map((line) => `${line.kind}:${line.text}`)).toEqual(['equal:a', 'remove:b', 'equal:c', 'add:d']);
  });

  it('is empty for an unchanged body', () => {
    expect(lineDiff('same', 'same')).toEqual([{ kind: 'equal', text: 'same' }]);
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
});
