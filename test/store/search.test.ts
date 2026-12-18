import { describe, expect, it } from 'vitest';

import { importPages } from '../../src/store/import';
import { searchPages } from '../../src/store/search';
import { anonymousReader } from '../../src/store/types';
import { operator, readerAt, seed } from './fixtures';

describe('search (§3, K3)', () => {
  it('never returns a row the reader cannot see', async () => {
    await seed();

    const anonymous = await searchPages(anonymousReader, 'page');
    expect(anonymous.map((hit) => hit.path).sort()).toEqual(['/', '/public']);

    const level2 = await searchPages(readerAt(2), 'page');
    expect(level2.map((hit) => hit.path)).toContain('/internal');
    expect(level2.map((hit) => hit.path)).not.toContain('/secret');
  });

  it('snippets come only from rows that passed the visibility filter', async () => {
    await importPages(operator(), [
      { path: '/visible', title: 'Visible', level: 1, body_md: 'the needle is here' },
      { path: '/hidden', title: 'Hidden', level: 4, body_md: 'the needle is also here' },
    ]);

    const hits = await searchPages(anonymousReader, 'needle');
    expect(hits.map((hit) => hit.path)).toEqual(['/visible']);
    expect(hits[0].snippet).toContain('needle');
  });

  it('treats `%`, `_` and quotes as literals and still answers 200', async () => {
    await seed();

    for (const query of ['%', '_', '\\', '"', "'; DROP TABLE pages; --"]) {
      const hits = await searchPages(anonymousReader, query);
      expect(Array.isArray(hits)).toBe(true);
    }

    // A bare `%` must not behave like a wildcard that matches every page.
    expect(await searchPages(anonymousReader, '%')).toEqual([]);
  });

  it('caps results at 20', async () => {
    const entries = Array.from({ length: 25 }, (_, index) => ({
      path: `/bulk/${index}`,
      title: `Bulk ${index}`,
      level: 1,
      order: 100 + index,
      body_md: 'bulkword',
    }));
    await importPages(operator(), entries);

    const hits = await searchPages(anonymousReader, 'bulkword');
    expect(hits).toHaveLength(20);
  });

  it('returns a plain-text snippet, not the stored Markdown', async () => {
    await importPages(operator(), [
      { path: '/markup', title: 'Markup', level: 1, body_md: 'strataplain **bold** and `code` and [text](/docs/x)' },
    ]);

    const hits = await searchPages(anonymousReader, 'strataplain');
    const hit = hits.find((candidate) => candidate.path === '/markup');
    expect(hit).toBeDefined();
    const snippet = hit?.snippet ?? '';
    expect(snippet).toContain('strataplain');
    expect(snippet).toContain('bold');
    expect(snippet).toContain('text');
    expect(snippet).not.toContain('**');
    expect(snippet).not.toContain('`');
    expect(snippet).not.toContain('](');
    // A complete link loses its destination too (R1 §1: clipping, not redaction).
    expect(snippet).not.toContain('/docs/x');
  });

  it("keeps an image's alternative text in a snippet", async () => {
    await importPages(operator(), [
      { path: '/figure', title: 'Figure', level: 1, body_md: 'strataplain ![needle diagram](/files/1) tail' },
    ]);

    const hits = await searchPages(anonymousReader, 'strataplain');
    expect(hits.find((candidate) => candidate.path === '/figure')?.snippet).toContain('needle diagram');
  });
});
