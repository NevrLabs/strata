import MarkdownIt from 'markdown-it';
import { describe, expect, it } from 'vitest';

import { GET as llms } from '../../src/plugin/routes/llms';
import { GET as twin } from '../../src/plugin/routes/twin';
import { markdownForReader, pageLinks, renderMarkdown } from '../../src/render/markdown';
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

/** A link to a page the anonymous reader may not see. */
const X = '[x](/docs/internal)';

/**
 * The fuzz's leak oracle: a hidden destination the twin source shows and the
 * HTML does not. Destinations are compared, each numbered apart, never counted:
 * one the twin lost and one it leaked must not cancel out (RV5 m1).
 */
const leaks = (served: string, page: string): boolean => {
  const shown = (text: string): string[] => text.match(/\/docs\/internal-\d+/g) ?? [];
  const inPage = new Set(shown(page));
  return shown(served).some((destination) => !inPage.has(destination));
};

/** The twin's body, without its frontmatter. */
const twinBody = async (slug: string): Promise<string> => {
  const text = await (await twinCall(slug)).response.text();
  return text.slice(text.indexOf('\n---\n\n') + '\n---\n\n'.length);
};

/**
 * One public page per case, `/<prefix>-<name>`, and the anonymous reader's twin
 * of each compared whole: a red run shows every form that is still wrong.
 */
const expectTwins = async (
  prefix: string,
  order: number,
  cases: Array<[name: string, body: string, twin: string]>,
): Promise<void> => {
  await seed();
  await importPages(
    operator(),
    cases.map(([name, body], index) => ({
      path: `/${prefix}-${name}`,
      title: `${prefix} ${name}`,
      level: 1,
      order: order + index,
      body_md: body,
    })),
  );
  const served: Record<string, string> = {};
  for (const [name] of cases) served[name] = await twinBody(`${prefix}-${name}`);
  expect(served).toEqual(Object.fromEntries(cases.map(([name, , expected]) => [name, expected])));
};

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

  it('f1-twin-body-def-forms: a hidden definition is dropped in every form the parser reads (B1)', async () => {
    const dropped = 'x end\n\n';
    await expectTwins('def', 60, [
      ['quote-two-spaces', '[x][s] end\n\n>   [s]: /docs/internal\n', dropped],
      ['quote-three-spaces', '[x][s] end\n\n>    [s]: /docs/internal\n', dropped],
      ['quote-nested', '[x][s] end\n\n>  > [s]: /docs/internal\n', dropped],
      // The first definition wins, so `x` is a visible link and stays as stored.
      ['duplicate', '[x][s]\n\n[s]: /docs/public\n[s]: /docs/internal\n', '[x][s]\n\n[s]: /docs/public\n'],
      ['escaped-bracket', '[x][a\\]b] end\n\n[a\\]b]: /docs/internal\n', dropped],
      ['two-line-label', '[x][a b] end\n\n[a\nb]: /docs/internal\n', dropped],
      ['eszett', '[x][ß] end\n\n[ẞ]: /docs/internal\n', dropped],
      ['theta', '[x][θ] end\n\n[ϴ]: /docs/internal\n', dropped],
      ['lone-cr', '[x][s] end\r\r[s]: /docs/internal\r', dropped],
      ['title-next-line', '[x][s] end\n\n[s]: /docs/internal\n"see /docs/internal"\n', dropped],
      ['title-wraps', '[x][s] end\n\n[s]: /docs/internal "see\n/docs/internal"\n', dropped],
      [
        'quote-title',
        '[x][s] end\n\n> [s]: /docs/internal\n> "see /docs/internal"\n>\n> tail\n',
        'x end\n\n>\n> tail\n',
      ],
      // R5-3: the lines after a definition stay, and stay in their list item.
      [
        'item-text',
        '[x][s] end\n\n- [s]: /docs/internal\n  ordinary text\n  - nested item\n',
        'x end\n\n- \n  ordinary text\n  - nested item\n',
      ],
      ['item-blank', '[x][s] end\n\n- [s]: /docs/internal\n\n  ordinary text\n', 'x end\n\n- \n  ordinary text\n'],
      ['item-alone', '[x][s] end\n\n- [s]: /docs/internal\n- other item\n', 'x end\n\n- other item\n'],
      // R5-7: a visible definition's title is not read as another definition.
      [
        'visible-title',
        '[x][s]\n[y][t] end\n\n[s]: /docs/internal\n[t]: /docs/public "title\n    [s]: innocuous\n    end"\n',
        'x\n[y](/docs/public "title&#10;[s]: innocuous&#10;end") end\n\n[t]: /docs/public "title\n    [s]: innocuous\n    end"\n',
      ],
      // Only a hidden target goes: a definition no link uses stays when its page is visible.
      ['unused-visible', '[x][s] end\n\n[s]: /docs/internal\n[u]: /docs/public\n', 'x end\n\n[u]: /docs/public\n'],
      // m3: a definition only images use stays. One a link uses goes, and an image
      // that shared it is written inline, its address as written (design §3).
      ['image-only', '![p][t] end\n\n[t]: ./pic.png\n', '![p][t] end\n\n[t]: ./pic.png\n'],
      ['image-shared', '[x][t] end\n\n![p][t]\n\n[t]: /docs/internal\n', 'x end\n\n![p](/docs/internal)\n\n'],
      ['image-shared-run', '[x][t] ![p][t]\n\n[t]: /docs/internal\n', 'x ![p](/docs/internal)\n\n'],
    ]);
  });

  it('f1-twin-body-row: a table row is rebuilt from its cells (B2)', async () => {
    const head = '| a | b |\n|---|---|\n';
    await expectTwins('row', 90, [
      ['code-first', `${head}| \`${X}\` | ${X} |\n`, `${head}| \`${X}\` | x |\n`],
      ['escaped-first', `${head}| \\${X} | ${X} |\n`, `${head}| \\[x\\](/docs/internal) | x |\n`],
      ['overflow', `| a |\n|---|\n| t | ${X} |\n`, '| a |\n|---|\n| t |\n'],
      ['title-in-definition', `[s]: /docs/internal "${X}"\n${head}| text | ${X} |\n`, `${head}| text | x |\n`],
      // R5-1: what surrounds the table survives.
      [
        'surroundings',
        `Preface\n\n${head}| plain | ${X} \\| y |\n\nAfterword\n`,
        `Preface\n\n${head}| plain | x \\| y |\n\nAfterword\n`,
      ],
      ['title-in-cell', `${head}| [ok](/docs/public "t") | ${X} |\n`, `${head}| [ok](/docs/public "t") | x |\n`],
      ['header', `| ${X} | [ok](/docs/public) |\n|---|---|\n| a | b |\n`, `| x | [ok](/docs/public) |\n|---|---|\n| a | b |\n`],
      ['code-pipe', `| a |\n|---|\n| \`c \\| d\` ${X} |\n`, '| a |\n|---|\n| `c \\| d` x |\n'],
      ['quoted', `> | a |\n> |---|\n> | ${X} |\n`, '> | a |\n> |---|\n> | x |\n'],
      // `table` runs before `list`: a header that looks like a list item is a row.
      ['list-like-header', `1. a \\| ${X}\n---\n`, '| 1. a \\| x |\n---\n'],
    ]);
  });

  it('f1-twin-body-alt: a link or an image in an image\'s alternative text is its text (B3)', async () => {
    await expectTwins('alt', 100, [
      ['link', `![a ${X}](/i.png)\n`, '![a x](/i.png)\n'],
      ['escape', `![c \\* d ${X}](/i.png)\n`, '![c \\* d x](/i.png)\n'],
      // RV5 B1: an image in an image's alt is flattened to text by the HTML, so
      // the twin keeps neither its address nor the definition it came from.
      ['nested-reference', '![a ![b][s]](/i.png)\n\n[s]: /docs/internal "Q3 layoffs"\n', '![a b](/i.png)\n\n'],
      ['nested-inline', '![a ![b](/docs/internal)](/i.png)\n', '![a b](/i.png)\n'],
    ]);
  });

  it('f1-twin-body-splice-newline: the fail-closed splice keeps the next block apart (M1)', async () => {
    await expectTwins('newline', 105, [
      ['heading', `- - ${X} a\n      next\n# Heading\n`, 'x a\nnext\n# Heading\n'],
      ['fence', `- - ${X} a\n      next\n\`\`\`\ncode\n\`\`\`\n`, 'x a\nnext\n```\ncode\n```\n'],
    ]);
  });

  it('f1-twin-body-ordered: text a removed link leaves at a line start stays text (R5-4)', async () => {
    await expectTwins('start', 110, [['ordered', '[1](/docs/internal). Item\n', '1\\. Item\n']]);
  });

  it('f1-twin-body-title: a visible link and an image keep their titles (R5-5)', async () => {
    await expectTwins('title', 115, [
      [
        'beside-hidden',
        `${X} and [ok](/docs/public "t") ![i](/i.png "u")\n`,
        'x and [ok](/docs/public "t") ![i](/i.png "u")\n',
      ],
      ['quote', `${X} [ok](/docs/public 'say "hi"')\n`, 'x [ok](/docs/public "say \\"hi\\"")\n'],
    ]);
    const index = { currentPath: '/guide', visible: new Set(['/guide/public']), fromIndex: true };
    expect(markdownForReader('[ok](./public "t")\n', index)).toBe('[ok](/docs/guide/public "t")\n');
  });

  it('f1-twin-body-html-suffix: a visible .html link names the page the HTML names (m4)', async () => {
    await expectTwins('suffix', 120, [
      [
        'html',
        '[ok](/docs/public.html) and [more](/docs/public.html#s)\n',
        '[ok](/docs/public) and [more](/docs/public#s)\n',
      ],
    ]);
  });

  it('f1-twin-body-perf: many blocks and one hidden definition stay linear (R5-6)', { timeout: 60_000 }, async () => {
    await seed();
    await importPages(operator(), [
      {
        path: '/perf',
        title: 'Perf',
        level: 1,
        order: 125,
        body_md: `${'short line\n\n'.repeat(30_000)}[x][s]\n\n[s]: /docs/internal\n`,
      },
    ]);
    // The clock only advances across I/O: the audit read before the call and
    // after it brackets the rendering.
    await listAudit(operator(), 1);
    const started = Date.now();
    const body = await twinBody('perf');
    await listAudit(operator(), 1);
    const elapsed = Date.now() - started;

    expect(body).not.toContain('/docs/internal');
    expect(elapsed).toBeLessThan(3000);
  });

  it('f1-twin-oracle: the fuzz compares hidden destinations, not how often they occur (RV5 m1)', () => {
    // Two visible images show one address twice; the source holds it once, and
    // a second address once, which only a nested image ever used.
    const body = '![p][t] ![q][t] ![a ![b][s]](/i.png)\n\n[t]: /docs/internal-1\n[s]: /docs/internal-2\n';
    const options = { currentPath: '/guide', visible: new Set<string>() };
    const page = renderMarkdown(body, options).html;
    const count = (text: string): number => text.split('/docs/internal').length - 1;

    // Served as stored, the second address leaks: a count does not see it.
    expect(count(body)).toBe(count(page));
    expect(leaks(body, page)).toBe(true);
    expect(leaks(markdownForReader(body, options), page)).toBe(false);
  });

  it('f1-twin-fuzz: the twin never shows or links what the HTML hides (K3)', { timeout: 60_000 }, () => {
    // The lane's differential fuzz: the twin against the HTML renderer, same body
    // and reader. LEAK: see `leaks` (a code span or an image address shows a
    // destination in both, and that is no leak). LIVE: the twin, rendered with
    // every link allowed, links a hidden page. One residual is not counted: a
    // dropped definition can turn an indented code block after it into a
    // paragraph (RV5 m2), so a link written in that block, which the HTML shows
    // as code, becomes a link. Fenced code, code spans and escaped text count.
    const PUBLIC = new Set(['/guide', '/public']);
    const options = (body: string) => ({
      currentPath: '/guide',
      visible: new Set(pageLinks(body, '/guide').filter((path) => PUBLIC.has(path))),
    });
    const everything = new MarkdownIt();

    // mulberry32: a plain LCG repeats documents after a short cycle.
    let seedState = 1;
    const rnd = (): number => {
      seedState = (seedState + 0x6d2b79f5) | 0;
      let t = Math.imul(seedState ^ (seedState >>> 15), 1 | seedState);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const pick = <T,>(list: readonly T[]): T => list[Math.floor(rnd() * list.length)]!;
    const times = (max: number, make: () => string): string[] => Array.from({ length: 1 + Math.floor(rnd() * max) }, make);

    // Every hidden destination is its own, so the oracle can tell them apart.
    let destinations = 0;
    const hidden = (): string => `/docs/internal-${++destinations}`;
    const link = (): string => `[x](${hidden()})`;
    const inline = (): string =>
      pick([
        link(), link(), 'word', '[ok](/docs/public)', '[x][s]', '[y][t]', '`' + link() + '`', '\\' + link(),
        '![im ' + link() + '](/i.png)', '**' + link() + '**', 'a &amp; b', link() + ' \\| z', '1', '. dot',
        '# h', '- d', `[1](${hidden()}). Item`, '*e*', '![p][t]',
        '![a ![b][s]](/i.png)', `![a ![b](${hidden()})](/i.png)`,
      ]);
    const run = (): string => times(3, inline).join(pick([' ', ' ', '\n', '']));
    const definition = (): string =>
      pick([
        `[s]: ${hidden()}`, `[s]:\n${hidden()}`, `[s]: ${hidden()} "t"`,
        `[s]: ${hidden()}\n"ti internal"`, `[s]: ${hidden()} "${link()}"`,
        '[t]: /docs/public', '[t]: /docs/public "a\n  b"',
        `[t]: /docs/public\n[s]: ${hidden()}`, `[s]: /docs/public\n[s]: ${hidden()}`,
        `[s]: ${hidden()}\npara`,
      ]);
    const cell = (): string => run().replace(/\n/g, ' ');
    // Up to three cells under two headers: the third has no token.
    const table = (): string => '| a | b |\n|---|---|\n' + times(2, () => '| ' + times(3, cell).join(' | ') + ' |').join('\n');
    const leaf = (): string =>
      pick([
        run, run, definition, definition, table,
        () => '```\n' + run() + '\n```',
        () => '## ' + cell(),
        () => cell() + '\n---',
        () => '    ' + cell(),
      ])();
    const prefix = (first: string, rest: string) => (text: string): string =>
      text.split('\n').map((line, index) => (index ? rest : first) + line).join('\n');
    const same = (text: string): string => text;
    const wrap = (text: string): string =>
      pick([same, same, same, prefix('> ', '> '), prefix('>   ', '>   '), prefix('- ', '  '), prefix('1. ', '   ')])(text);
    const document = (): string => {
      const text = times(4, () => wrap(wrap(leaf()))).join(pick(['\n\n', '\n\n', '\n'])) + '\n';
      return rnd() < 0.15 ? text.replace(/\n/g, '\r\n') : text;
    };

    // Heading ids are built from the source, so they are left out.
    const noId = (page: string): string => page.replace(/ id="[^"]*"/g, '');
    const indented = (body: string): string =>
      everything.parse(body, {}).filter((token) => token.type === 'code_block').map((token) => token.content).join('');
    const found: Array<[kind: 'LEAK' | 'LIVE', body: string, twin: string]> = [];
    const seen = new Set<string>();
    for (let index = 0; index < 4000; index += 1) {
      const body = document();
      if (seen.has(body)) continue;
      seen.add(body);
      const served = markdownForReader(body, options(body));
      const page = noId(renderMarkdown(body, options(body)).html);
      if (leaks(served, page)) found.push(['LEAK', body, served]);
      const linked = everything.render(served).match(/<a href="\/docs\/internal-\d+/g) ?? [];
      if (leaks(linked.join(' '), indented(body))) found.push(['LIVE', body, served]);
    }

    expect(seen.size).toBeGreaterThan(3000);
    expect({
      LEAK: found.filter(([kind]) => kind === 'LEAK').length,
      LIVE: found.filter(([kind]) => kind === 'LIVE').length,
      shortest: found.sort((a, b) => a[1].length - b[1].length).slice(0, 6),
    }).toEqual({ LEAK: 0, LIVE: 0, shortest: [] });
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
