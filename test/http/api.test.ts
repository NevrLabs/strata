import { describe, expect, it } from 'vitest';

import { GET } from '../../src/plugin/routes/api';
import { listAudit } from '../../src/store/audit';
import { importPages } from '../../src/store/import';
import { anonymousReader, type Reader } from '../../src/store/types';
import { setRestrictedMode } from '../archive';
import { operator, readerAt, seed, TOP } from '../store/fixtures';
import { fakeContext } from './context';

interface PageJson {
  path: string;
  title: string;
  status: string;
  level: number;
  revision_id: number;
  body_md: string;
}

/**
 * These calls stand in for a request the middleware resolved from a bearer
 * token: since K7 the API ignores cookies, so the header is what makes the
 * harness reader authoritative (and `reader` is that token's reader).
 */
const call = async (rest: string, reader = anonymousReader, method = 'GET') => {
  const { context } = fakeContext({
    // A verified bearer becomes an agent reader in the middleware.
    reader: reader.kind === 'user' ? { ...reader, kind: 'agent' } : reader,
    params: { rest },
    method,
    headers: { authorization: 'Bearer test' },
  });
  return GET(context);
};

const json = async <T>(response: Response): Promise<T> => (await response.json()) as T;

describe('JSON read API (K2)', () => {
  it('returns a visible page and hides the rest', async () => {
    await seed();

    const visible = await call('pages/public');
    expect(visible.status).toBe(200);
    expect((await json<PageJson>(visible)).path).toBe('/public');

    const hidden = await call('pages/internal');
    expect(hidden.status).toBe(404);
    expect(await hidden.text()).toBe('{"error":"not found"}');
  });

  it('answers a hidden object and a missing object with the same bytes', async () => {
    await seed();

    const hiddenPage = await call('pages/internal');
    const missingPage = await call('pages/does-not-exist');
    expect(hiddenPage.status).toBe(404);
    expect(await hiddenPage.text()).toBe(await missingPage.text());
    expect(hiddenPage.status).toBe(missingPage.status);
    expect(hiddenPage.headers.get('content-type')).toBe(missingPage.headers.get('content-type'));

    // The same revision is a 200 for a level-2 reader and a 404 for an anonymous one.
    const internal = await json<PageJson>(await call('pages/internal', readerAt(2)));
    const welcome = await json<PageJson>(await call('pages/'));
    expect(internal.revision_id).not.toBe(welcome.revision_id);

    const hiddenRevision = await call(`revisions/${internal.revision_id}`);
    const missingRevision = await call('revisions/999999');
    expect(hiddenRevision.status).toBe(404);
    expect(await hiddenRevision.text()).toBe(await missingRevision.text());

    const hiddenDiff = await call(`diffs/${welcome.revision_id}/${internal.revision_id}`);
    const missingDiff = await call('diffs/999998/999999');
    expect(hiddenDiff.status).toBe(404);
    expect(await hiddenDiff.text()).toBe(await missingDiff.text());
  });

  it('keeps HEAD identical to GET in headers, with no body', async () => {
    await seed();

    const get = await call('pages/internal');
    const head = await call('pages/internal', anonymousReader, 'HEAD');

    expect(head.status).toBe(get.status);
    expect([...head.headers]).toEqual([...get.headers]);
    expect(await head.text()).toBe('');
  });

  it('serves a visible revision at the reader level', async () => {
    await seed();
    const page = await json<PageJson>(await call('pages/internal', readerAt(2)));

    const revision = await call(`revisions/${page.revision_id}`, readerAt(2));
    expect(revision.status).toBe(200);
    expect((await json<{ level: number }>(revision)).level).toBe(2);
  });

  it('audits a top-level body read through the API, never a lower level or HEAD (K12, F4)', async () => {
    await seed();
    const reads = async () => (await listAudit(operator(), 100)).filter((row) => row.action === 'read').length;

    expect((await call('pages/internal', readerAt(2))).status).toBe(200);
    expect((await call('pages/secret', readerAt(TOP), 'HEAD')).status).toBe(200);
    expect((await call('pages/secret', readerAt(2))).status).toBe(404);
    expect(await reads()).toBe(0);

    const secret = await json<PageJson>(await call('pages/secret', readerAt(TOP)));
    expect(await reads()).toBe(1);
    expect((await call(`revisions/${secret.revision_id}`, readerAt(TOP))).status).toBe(200);
    expect(await reads()).toBe(2);
  });

  it('answers any id that is not a plain positive integer with the one 404 (F10)', async () => {
    await seed();
    const welcome = await json<PageJson>(await call('pages/'));
    const missing = await (await call('revisions/999999')).text();
    for (const id of [`0x${welcome.revision_id.toString(16)}`, `${welcome.revision_id}.0`, ` ${welcome.revision_id}`, 'abc', '-1', '0']) {
      const response = await call(`revisions/${id}`);
      expect(response.status).toBe(404);
      expect(await response.text()).toBe(missing);
    }
  });
});

describe('bearer API ignores cookies (K7)', () => {
  /**
   * `locals.reader` stands in for whatever the middleware built. With a session
   * cookie and no bearer it would be a signed-in user at the top clearance; the
   * API must treat that request as anonymous anyway.
   */
  const signedIn = readerAt(TOP);

  const cookieCall = async (rest: string, authorization?: string) => {
    const { context } = fakeContext({
      reader: signedIn,
      params: { rest },
      headers: authorization === undefined ? {} : { authorization },
    });
    return GET(context);
  };

  it('is anonymous on a cookie-only request', async () => {
    await seed();

    for (const rest of ['pages/secret', 'pages/internal']) {
      const response = await cookieCall(rest);
      expect(response.status).toBe(404);
      const missing = await cookieCall('pages/nothing-here');
      expect(await response.text()).toBe(await missing.text());
    }

    // A cookie reader with an Authorization header (e.g. `/_strata/%61pi/…`,
    // which the scope check sees undecoded) is still anonymous (R2-P3 N1).
    expect((await cookieCall('pages/secret', 'Bearer test')).status).toBe(404);
    // The token's own reader is served, so the 404s above are K7, not a broken fixture.
    expect((await call('pages/secret', readerAt(TOP))).status).toBe(200);
  });
});

describe('agent search (N5)', () => {
  const agentAt = (clearance: number) => ({ ...readerAt(clearance), kind: 'agent' as const });

  const search = async (q: string, reader: Reader = anonymousReader) => {
    const { context } = fakeContext({
      reader,
      params: { rest: 'search' },
      url: `https://strata.test/_strata/api/search?q=${encodeURIComponent(q)}`,
      headers: { authorization: 'Bearer test' },
    });
    return GET(context);
  };

  it('runs the cookie route\'s query at the agent\'s clearance', async () => {
    await seed();

    const hits = await json<{ path: string }[]>(await search('page', agentAt(2)));
    expect(hits.map((hit) => hit.path)).toEqual(['/', '/public', '/internal']);

    // A cookie reader is anonymous here (K7), so a level-2-only term finds nothing.
    expect(await json<unknown[]>(await search('internal', readerAt(TOP)))).toEqual([]);
  });

  it('audits a top-level hit through the API (K12)', async () => {
    await seed();
    await importPages(operator(), [
      { path: '/top-api-search', title: 'Top API search', level: TOP, body_md: 'wombat lives here' },
    ]);
    const reads = async () => (await listAudit(operator(), 100)).filter((row) => row.action === 'read').length;
    const before = await reads();

    expect(await json<unknown[]>(await search('wombat', agentAt(TOP)))).toHaveLength(1);
    expect(await reads()).toBe(before + 1);

    // The row says it was a search snippet, and a page view through the same API
    // does not (R-P6 m4).
    // The log is newest first.
    const newestRead = async (): Promise<unknown> =>
      JSON.parse((await listAudit(operator(), 100)).filter((row) => row.action === 'read')[0]!.detail_json!);
    expect(await newestRead()).toEqual({ kind: 'agent', via: 'search' });
    expect((await call('pages/secret', agentAt(TOP))).status).toBe(200);
    expect(await newestRead()).toEqual({ kind: 'agent' });

    // A reader below the top level still sees nothing for that page.
    expect(await json<unknown[]>(await search('wombat', agentAt(TOP - 1)))).toEqual([]);
    // The page view above is the second audited read.
    expect(await reads()).toBe(before + 2);
  });

  it('a teaser hit through the API writes no read row, while a visible hit still does (K2 teaser, K12)', async () => {
    await seed();
    await importPages(operator(), [
      { path: '/api-teaser-search', title: 'API teaser', level: TOP, body_md: 'api teaser body' },
    ]);
    await setRestrictedMode('teaser');
    try {
      const reads = async () => (await listAudit(operator(), 100)).filter((row) => row.action === 'read').length;
      const before = await reads();

      const teaser = await search('API teaser', agentAt(1));
      const teaserHits = await json<{ path: string; teaser?: boolean }[]>(teaser);
      expect(teaserHits.find((hit) => hit.path === '/api-teaser-search')).toMatchObject({ teaser: true });
      expect(await reads()).toBe(before);

      const visible = await search('API teaser', agentAt(TOP));
      expect(await json<unknown[]>(visible)).toHaveLength(1);
      expect(await reads()).toBe(before + 1);
    } finally {
      await setRestrictedMode('hidden');
    }
  });
});

