import { describe, expect, it } from 'vitest';

import { GET as llms } from '../../src/plugin/routes/llms';
import { GET as twin } from '../../src/plugin/routes/twin';
import { listAudit } from '../../src/store/audit';
import { importPages } from '../../src/store/import';
import { anonymousReader, type Reader } from '../../src/store/types';
import { saveRevision } from '../../src/store/write';
import { failAuditInserts, setRestrictedMode } from '../archive';
import { operator, readerAt, seed, TOP } from '../store/fixtures';
import { fakeContext } from './context';

/**
 * F1 (§11, O16): the Markdown twin and the request-time `llms.txt` — exactly as
 * hidden as the HTML (K2), one visibility set for links and the index (K3),
 * `private, no-store` (K5), audited inline and refused without its row (K12),
 * and the twin is the cookie surface only (K7, P4).
 */
const twinCall = async (
  slug: string,
  reader: Reader = anonymousReader,
  options: { method?: string; headers?: Record<string, string> } = {},
) => {
  const { context, rewrites } = fakeContext({
    reader,
    params: { slug },
    url: `https://strata.test/docs/${slug}.md`,
    method: options.method ?? 'GET',
    headers: options.headers ?? {},
  });
  return { response: await twin(context), rewrites };
};

const llmsCall = async (reader: Reader = anonymousReader, method = 'GET') => {
  const { context } = fakeContext({
    reader,
    url: 'https://strata.test/llms.txt',
    method,
  });
  return llms(context);
};

const agentAt = (clearance: number): Reader => ({
  kind: 'agent',
  sub: 'agent',
  clearance: clearance,
  perms: [],
});

describe('the Markdown twin (F1)', () => {
  it('f1-twin-hidden-vs-missing: a hidden twin and a missing twin are the one 404', async () => {
    await seed();

    const hidden = await twinCall('internal');
    const missing = await twinCall('nothing-here');

    expect(hidden.rewrites).toEqual(['/404']);
    expect(missing.rewrites).toEqual(['/404']);
    expect(hidden.response.status).toBe(404);
    expect(missing.response.status).toBe(404);
    expect(await hidden.response.text()).toBe(await missing.response.text());
    expect([...hidden.response.headers]).toEqual([...missing.response.headers]);
  });

  it('f1-twin-level-404: a twin is served only at the reader\'s clearance', async () => {
    await seed();

    // A level-2 twin for a level-1 reader is the one 404 …
    const anonymous = await twinCall('internal');
    expect(anonymous.rewrites).toEqual(['/404']);
    // … and the same twin at clearance 2 is the page's Markdown.
    const cleared = await twinCall('internal', readerAt(2));
    expect(cleared.response.status).toBe(200);
    expect(await cleared.response.text()).toContain('Internal page.');
    // A level-4 twin stays hidden from a level-2 reader.
    const below = await twinCall('secret', readerAt(2));
    expect(below.rewrites).toEqual(['/404']);
    expect((await twinCall('secret', readerAt(TOP))).response.status).toBe(200);
  });

  it('f1-twin-headers: the twin and llms.txt are private, no-store Markdown (K5)', async () => {
    await seed();

    const { response } = await twinCall('public');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/markdown; charset=utf-8');
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    const body = await response.text();
    expect(body).toContain('---\ntitle: "Public"\nurl: https://strata.test/docs/public\nlevel: 1\n---\n\n');
    expect(body).toContain('A public page.');

    const index = await llmsCall();
    expect(index.status).toBe(200);
    expect(index.headers.get('content-type')).toBe('text/markdown; charset=utf-8');
    expect(index.headers.get('cache-control')).toBe('private, no-store');

    // HEAD answers the headers with no body (K12: no read row for a HEAD).
    const head = await twinCall('public', anonymousReader, { method: 'HEAD' });
    expect(head.response.status).toBe(200);
    expect(await head.response.text()).toBe('');
  });

  it('f1-twin-bearer-anonymous: an agent reader is anonymous on the twin (K7, P4)', async () => {
    await seed();

    // A bearer is verified only inside `/_strata/api/`, so an agent reader on
    // the twin is anonymous: a level-2 twin is the one 404 for it.
    for (const slug of ['internal', 'secret']) {
      const agent = await twinCall(slug, agentAt(TOP));
      expect(agent.rewrites).toEqual(['/404']);
      expect(agent.response.status).toBe(404);
    }
    // The same twin is served to a signed-in reader: the 404s above are K7.
    expect((await twinCall('internal', readerAt(2))).response.status).toBe(200);
  });

  it('f1-llms-reader-filtered: a twin\'s link to a hidden page is plain text (K3)', async () => {
    await seed();
    await importPages(operator(), [
      {
        path: '/linked',
        title: 'Linked',
        level: 1,
        order: 9,
        body_md: 'A [link to internal](/docs/internal) and a [link to public](/docs/public).\n',
      },
    ]);

    const { response } = await twinCall('linked');
    const body = await response.text();
    expect(body).toContain('A link to internal and a [link to public](/docs/public).');
    expect(body).not.toContain('/docs/internal');
  });

  it('f1-twin-body-verbatim: a rebuilt inline run keeps the stored entities and escapes (R1)', async () => {
    await seed();
    await importPages(operator(), [
      {
        path: '/entities',
        title: 'Entities',
        level: 1,
        order: 10,
        body_md: 'A &amp; B [x](/docs/internal) \\| c &lt;t&gt;\n',
      },
    ]);

    const { response } = await twinCall('entities');
    const body = await response.text();
    expect(body).toContain('A &amp; B x \\| c &lt;t&gt;');
    expect(body).not.toContain('/docs/internal');
  });

  it('f1-llms-encoding: llms.txt encodes the twin link and keeps a title on one line (R3)', async () => {
    await seed();
    await importPages(operator(), [
      { path: '/a b (c)', title: 'Spaced', level: 1, order: 11, body_md: 'x' },
      { path: '/forged', title: 'One\n- [Two](/docs/hidden)', level: 1, order: 12, body_md: 'y' },
    ]);

    const index = await (await llmsCall()).text();
    expect(index).toContain('- [Spaced](/docs/a%20b%20%28c%29.md)');
    expect(index).toContain('- [One - \\[Two\\](/docs/hidden)](/docs/forged.md)');
    expect(index.split('\n').some((line) => line.startsWith('- [Two]'))).toBe(false);
  });

  it('f1-twin-body-forms: a hidden link never leaks in any block form (R2-1)', async () => {
    await seed();
    const forms: Array<[string, string]> = [
      ['blockquote', '> [x](/docs/internal) and [ok](/docs/public)\n> next'],
      ['list', '- [x](/docs/internal) and [ok](/docs/public)\n  next'],
      ['crlf', '[x](/docs/internal) and [ok](/docs/public)\r\nnext'],
      ['table', '| a | b |\n|---|---|\n| [x](/docs/internal) \\| y | [ok](/docs/public) |'],
      ['table-cell', '| a |\n|---|\n| [x](/docs/internal) \\| [ok](/docs/public) |'],
      ['reference', '[x][secret] and [ok](/docs/public)\n\n[secret]: /docs/internal'],
      ['entity', '> [x](/docs/internal) &amp; y and [ok](/docs/public)\n> next'],
      ['nested', '- - [x](/docs/internal) and [ok](/docs/public)\n      next'],
      ['paragraph', '[x](/docs/internal) and [ok](/docs/public)'],
    ];
    await importPages(
      operator(),
      forms.map(([name, body], index) => ({
        path: `/form-${name}`,
        title: `Form ${name}`,
        level: 1,
        order: 20 + index,
        body_md: body + '\n',
      })),
    );

    for (const [name] of forms) {
      const { response } = await twinCall(`form-${name}`);
      const body = await response.text();
      expect(body, name).not.toContain('/docs/internal');
      expect(body, name).not.toContain('Internal');
      expect(body, name).not.toContain('secret');
      expect(body, name).toContain('/docs/public');
      expect(body, name).toContain('ok');
    }
  });

  it('f1-twin-body-splice: a hidden cell after another cell and a nested list reach the fail-closed splice (r5041805684, R2-1)', async () => {
    await seed();
    await importPages(operator(), [
      {
        path: '/splice-table',
        title: 'Splice table',
        level: 1,
        order: 33,
        body_md: '| a | b |\n|---|---|\n| plain | [x](/docs/internal) \\| y |\n',
      },
      {
        path: '/splice-nested',
        title: 'Splice nested',
        level: 1,
        order: 34,
        body_md: '- - [x](/docs/internal) and [ok](/docs/public)\n      next\n',
      },
    ]);

    for (const [slug, visibleLink] of [
      ['splice-table', ''],
      ['splice-nested', '/docs/public'],
    ] as const) {
      const { response } = await twinCall(slug);
      const body = await response.text();
      expect(body, slug).not.toContain('/docs/internal');
      expect(body, slug).toContain('x');
      if (visibleLink !== '') expect(body, slug).toContain(visibleLink);
    }
  });

  it('f1-twin-body-ref-forms: a reference definition in a list item or on two lines is dropped (R3-1)', async () => {
    await seed();
    await importPages(operator(), [
      { path: '/ref-list', title: 'Ref list', level: 1, order: 35, body_md: '[x][s]\n\n- [s]: /docs/internal\n' },
      {
        path: '/ref-next-line',
        title: 'Ref next line',
        level: 1,
        order: 36,
        body_md: '[x][s]\n\n[s]:\n/docs/internal\n',
      },
    ]);

    for (const slug of ['ref-list', 'ref-next-line']) {
      const { response } = await twinCall(slug);
      const body = await response.text();
      expect(body, slug).not.toContain('/docs/internal');
      expect(body, slug).toContain('x');
    }
  });

  it('f1-twin-body-ref-depth: a reference definition at any list depth is dropped (R4-1)', async () => {
    await seed();
    const cases: Array<[string, string, string]> = [
      ['/ref-depth-2', '- outer\n  - middle\n    - [s]: /docs/internal\n', '- outer\n  - middle'],
      ['/ref-depth-3', '- outer\n  - middle\n    - inner\n      - [s]: /docs/internal\n', '    - inner'],
      ['/ref-depth-text', '- outer\n  - middle\n    - [s]: /docs/internal\n\n      text\n', '      text'],
      ['/ref-depth-blank', '- outer\n\n  - middle\n\n    - [s]: /docs/internal\n', '  - middle'],
      ['/ref-depth-ordered', '1. outer\n   1. middle\n      - [s]: /docs/internal\n', '   1. middle'],
      ['/ref-depth-title', '- outer\n  - middle\n    - [s]: /docs/internal "t"\n', '  - middle'],
      ['/ref-depth-next', '- outer\n  - middle\n    - [s]:\n      /docs/internal\n', '  - middle'],
    ];
    await importPages(
      operator(),
      cases.map(([path, list], index) => ({
        path,
        title: `Ref depth ${index + 1}`,
        level: 1,
        order: 41 + index,
        body_md: `[x][s]\n\n${list}`,
      })),
    );

    for (const [path, , keep] of cases) {
      const { response } = await twinCall(path.slice(1));
      const body = await response.text();
      expect(body, path).not.toContain('/docs/internal');
      expect(body, path).toContain('x');
      expect(body, path).toContain(keep);
    }
  });

  it('f1-twin-body-ref-offset: a two-line definition does not shift the next one (R3-2)', async () => {
    await seed();
    await importPages(operator(), [
      {
        path: '/ref-offset',
        title: 'Ref offset',
        level: 1,
        order: 37,
        body_md: '[x][s] [y][t]\n\n[s]:\n  /docs/internal\n\n[t]: /docs/internal-two\n',
      },
    ]);

    const { response } = await twinCall('ref-offset');
    const body = await response.text();
    expect(body).not.toContain('/docs/internal');
    expect(body).not.toContain('ocs/internal-two');
    expect(body).toContain('x');
    expect(body).toContain('y');
  });

  it('f1-twin-body-soft-break: a block marker after a soft break is escaped (r5041805645)', async () => {
    await seed();
    await importPages(operator(), [
      {
        path: '/soft-break',
        title: 'Soft break',
        level: 1,
        order: 38,
        body_md: '[x](/docs/internal)\n[# Header](/docs/internal)\n',
      },
    ]);

    const { response } = await twinCall('soft-break');
    const body = await response.text();
    expect(body).not.toContain('/docs/internal');
    expect(body).toContain('\\# Header');
  });

  it('f1-twin-body-code-fence: a code span keeps its fence (r5041805649)', async () => {
    await seed();
    await importPages(operator(), [
      {
        path: '/code-fence',
        title: 'Code fence',
        level: 1,
        order: 39,
        body_md: '``` `` ``` [x](/docs/internal)\n',
      },
    ]);

    const { response } = await twinCall('code-fence');
    const body = await response.text();
    expect(body).not.toContain('/docs/internal');
    expect(body).toContain('``` `` ``` x');
    expect(body).not.toContain('\\```');
  });

  it('f1-twin-body-ref-fence: a definition-shaped line inside a fence stays (r5041805656)', async () => {
    await seed();
    await importPages(operator(), [
      {
        path: '/ref-fence',
        title: 'Ref fence',
        level: 1,
        order: 40,
        body_md: '[x][s]\n\n[s]: /docs/internal\n\n```md\n[s]: /docs/public\n```\n',
      },
    ]);

    const { response } = await twinCall('ref-fence');
    const body = await response.text();
    expect(body).not.toContain('/docs/internal');
    expect(body).toContain('[s]: /docs/public');
    expect(body).toContain('x');
  });

  it('f1-twin-body-block-syntax: hidden link text cannot become block syntax (r5041293692)', async () => {
    await seed();
    await importPages(operator(), [
      {
        path: '/block-syntax',
        title: 'Block syntax',
        level: 1,
        order: 30,
        body_md: '[1. Item](/docs/internal) and [ok](/docs/public)\n\n[# Heading](/docs/internal)\n',
      },
    ]);

    const { response } = await twinCall('block-syntax');
    const body = await response.text();
    expect(body).toContain('1\\. Item');
    expect(body).toContain('\\# Heading');
    expect(body).not.toContain('/docs/internal');
  });

  it('f1-twin-body-code-and-dest: code spans and destinations survive a rebuilt run (r5041293698, r5041293704)', async () => {
    await seed();
    await importPages(operator(), [
      {
        path: '/code-dest',
        title: 'Code and destinations',
        level: 1,
        order: 31,
        body_md:
          '[x](/docs/internal) `` `a` `` and [ok](https://example.com/a(b)) ![img](https://example.com/i(1).png)\n',
      },
    ]);

    const { response } = await twinCall('code-dest');
    const body = await response.text();
    expect(body).toContain('`` `a` ``');
    expect(body).toContain('](<https://example.com/a(b)>)');
    expect(body).toContain('](<https://example.com/i(1).png>)');
  });

  it('f1-llms-teaser-escaped: a teaser title is plain text on one line (r5041293686)', async () => {
    await seed();
    await importPages(operator(), [
      {
        path: '/teaser-markup',
        title: '*One* [x](y)\nTwo',
        level: 3,
        order: 32,
        body_md: 'Teaser body.\n',
      },
    ]);

    const index = await (async () => {
      await setRestrictedMode('teaser');
      try {
        return await (await llmsCall()).text();
      } finally {
        await setRestrictedMode('hidden');
      }
    })();
    expect(index).toContain('- \\*One\\* \\[x\\](y) Two (level 3)');
    expect(index.split('\n').some((line) => line.startsWith('- *One*'))).toBe(false);
  });

  it('f1-stored-md-path: a stored path ending in .md is refused at write and import (R4)', async () => {
    await seed();
    await expect(
      importPages(operator(), [{ path: '/a.md', title: 'A', level: 1, body_md: 'body' }]),
    ).rejects.toThrow(/ends in \.md/);
    await expect(
      saveRevision(operator(), {
        path: '/b.md',
        title: 'B',
        level: 1,
        order: 0,
        description: '',
        body_md: 'b',
        base_revision_id: null,
      }),
    ).rejects.toThrow(/ends in \.md/);
  });

  it('f1-llms-reader-filtered: llms.txt lists only the reader\'s pages (K3)', async () => {
    await seed();

    const anonymous = await (await llmsCall()).text();
    expect(anonymous).toContain('- [Welcome](/docs/.md)');
    expect(anonymous).toContain('- [Public](/docs/public.md)');
    expect(anonymous).not.toContain('/docs/internal.md');
    expect(anonymous).not.toContain('/docs/secret.md');
    expect(anonymous).not.toContain('Internal');

    const cleared = await (await llmsCall(readerAt(2))).text();
    expect(cleared).toContain('- [Internal](/docs/internal.md)');
    expect(cleared).not.toContain('/docs/secret.md');

    // K2 teaser: the title and level as plain text, never a link.
    await setRestrictedMode('teaser');
    try {
      const teaser = await (await llmsCall()).text();
      expect(teaser).toContain('- Internal (level 2)');
      expect(teaser).not.toContain('/docs/internal.md');
      expect(teaser).not.toContain('/docs/secret.md');
      expect(teaser).not.toContain('[Secret]');
    } finally {
      await setRestrictedMode('hidden');
    }
  });

  it('f1-twin-audit-fail-closed: the twin and llms.txt audit inline and refuse without their row (K12)', async () => {
    await seed();
    const rows = async (action: string) => (await listAudit(operator(), 200)).filter((row) => row.action === action);

    const readsBefore = (await rows('read')).length;
    expect((await twinCall('secret', readerAt(TOP))).response.status).toBe(200);
    expect((await rows('read')).length).toBe(readsBefore + 1);

    const viewsBefore = (await rows('llms_view')).length;
    expect((await llmsCall()).status).toBe(200);
    const views = await rows('llms_view');
    expect(views.length).toBe(viewsBefore + 1);
    expect(JSON.parse(views[0]!.detail_json!)).toMatchObject({ kind: 'anonymous' });

    // A HEAD is no read: no row.
    expect((await llmsCall(anonymousReader, 'HEAD')).status).toBe(200);
    expect((await rows('llms_view')).length).toBe(viewsBefore + 1);

    await failAuditInserts(true);
    try {
      await expect(twinCall('secret', readerAt(TOP))).rejects.toThrow(/test audit failure/);
      await expect(llmsCall()).rejects.toThrow(/test audit failure/);
    } finally {
      await failAuditInserts(false);
    }
    expect((await rows('read')).length).toBe(readsBefore + 1);
    expect((await rows('llms_view')).length).toBe(viewsBefore + 1);
  });
});
