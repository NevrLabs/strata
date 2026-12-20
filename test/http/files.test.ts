import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

import { GET } from '../../src/plugin/routes/files';
import { createAttachment } from '../../src/store/attachments';
import { getPage } from '../../src/store/pages';
import { anonymousReader } from '../../src/store/types';
import { operator, readerAt, seed } from '../store/fixtures';
import { fakeContext } from './context';

let seq = 0;

const attach = async (type: string) => {
  await seed();
  const page = await getPage(operator(), '/public');
  seq += 1;
  const key = `files/${seq}-${type.replace('/', '-')}`;
  await env.FILES.put(`1/${key}`, 'body');
  return createAttachment(operator(), page!.id, { r2Key: key, sniffedType: type, bytes: 4, sha256: 'h' });
};

describe('attachment route (K10, K13)', () => {
  it('serves a png inline under the K10 headers', async () => {
    const id = await attach('image/png');
    const { context } = fakeContext({ reader: anonymousReader, params: { id: String(id) } });
    const response = await GET(context);

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('image/png');
    expect(response.headers.get('content-disposition')).toMatch(/^inline;/);
    expect(response.headers.get('content-security-policy')).toBe("sandbox; default-src 'none'");
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(await response.text()).toBe('body');
  });

  it('never renders html or svg inline', async () => {
    for (const type of ['text/html', 'image/svg+xml', 'text/javascript']) {
      const id = await attach(type);
      const { context } = fakeContext({ reader: anonymousReader, params: { id: String(id) } });
      const response = await GET(context);

      // Only allowlisted types keep their type: a stored script is never same-origin script (F9).
      expect(response.headers.get('content-type')).toBe('application/octet-stream');
      expect(response.headers.get('content-disposition')).toMatch(/^attachment;/);
      expect(response.headers.get('content-security-policy')).toBe("sandbox; default-src 'none'");
      expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    }
  });

  it('serves a pdf as a download, never inline (F14)', async () => {
    const id = await attach('application/pdf');
    const { context } = fakeContext({ reader: anonymousReader, params: { id: String(id) } });
    const response = await GET(context);

    // Chromium refuses its PDF viewer under `CSP: sandbox`, so the safe serving
    // is a download — like every non-inline type.
    expect(response.headers.get('content-type')).toBe('application/octet-stream');
    expect(response.headers.get('content-disposition')).toMatch(/^attachment;/);
    expect(response.headers.get('content-security-policy')).toBe("sandbox; default-src 'none'");
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('sends a hidden or missing attachment to the one 404 renderer (K2, K13)', async () => {
    for (const id of ['999999', 'not-a-number', '-1', '1e2', '0x1']) {
      const { context, rewrites } = fakeContext({ reader: anonymousReader, params: { id } });
      const response = await GET(context);

      expect(response.status).toBe(404);
      expect(rewrites).toEqual(['/404']);
    }

    // A level-2 attachment on a level-2 page is still a 404 for an anonymous reader.
    await seed();
    const page = await getPage(readerAt(2), '/internal');
    await env.FILES.put('1/files/internal.png', 'body');
    const id = await createAttachment(operator(), page!.id, {
      r2Key: 'files/internal.png',
      sniffedType: 'image/png',
      bytes: 4,
      sha256: 'i',
    });

    const { context, rewrites } = fakeContext({ reader: anonymousReader, params: { id: String(id) } });
    expect((await GET(context)).status).toBe(404);
    expect(rewrites).toEqual(['/404']);
  });

  it('answers HEAD with the same headers and no body', async () => {
    const id = await attach('image/png');
    const { context } = fakeContext({ reader: anonymousReader, params: { id: String(id) }, method: 'HEAD' });
    const response = await GET(context);

    expect(response.status).toBe(200);
    expect(response.headers.get('content-disposition')).toMatch(/^inline;/);
    expect(await response.text()).toBe('');
  });
});
