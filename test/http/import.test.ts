import { describe, expect, it } from 'vitest';

import { POST } from '../../src/plugin/routes/import';
import { operatorAuthorised } from '../../src/store/import';
import { listAudit } from '../../src/store/audit';
import { getPage } from '../../src/store/pages';
import { anonymousReader } from '../../src/store/types';
import { operator, readerAt } from '../store/fixtures';
import { fakeContext } from './context';

const TOKEN = 'test-operator-token';

const post = async (body: unknown, token?: string) => {
  const { context, rewrites } = fakeContext({
    reader: anonymousReader,
    method: 'POST',
    body,
    headers: token === undefined ? {} : { authorization: `Bearer ${token}` },
  });
  return { response: await POST(context), rewrites };
};

const page = { path: '/imported', title: 'Imported', level: 2, body_md: 'hello' };

describe('operator import (K15)', () => {
  it('compares the token in constant time and refuses anything else', async () => {
    expect(await operatorAuthorised(new Request('https://x/', { headers: { authorization: `Bearer ${TOKEN}` } }))).toBe(
      true,
    );
    expect(await operatorAuthorised(new Request('https://x/', { headers: { authorization: 'Bearer wrong' } }))).toBe(
      false,
    );
    expect(await operatorAuthorised(new Request('https://x/'))).toBe(false);
  });

  it('answers 404 — not 401 — for a missing or wrong token, and writes nothing', async () => {
    for (const token of [undefined, 'wrong', '']) {
      const { response, rewrites } = await post([page], token);
      expect(response.status).toBe(404);
      expect(rewrites).toEqual(['/404']);
    }
    expect(await getPage(operator(), '/imported')).toBeNull();
  });

  it('imports and publishes behind the right token', async () => {
    const { response } = await post([page], TOKEN);
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ imported: 1 });

    const atLevel2 = await getPage(readerAt(2), '/imported');
    expect(atLevel2).toMatchObject({ title: 'Imported', status: 'published' });
    expect(await getPage(anonymousReader, '/imported')).toBeNull();
  });

  it('rejects a batch over 50 revisions and a level the operator cannot grant', async () => {
    const tooMany = Array.from({ length: 51 }, (_, index) => ({ ...page, path: `/bulk/${index}` }));
    expect((await post(tooMany, TOKEN)).response.status).toBe(400);

    expect((await post([{ ...page, path: '/toohigh', level: 5 }], TOKEN)).response.status).toBe(400);
    expect(await getPage(operator(), '/toohigh')).toBeNull();
  });

  it('writes nothing when any entry of a batch is invalid (F3)', async () => {
    const before = (await listAudit(operator(), 100)).length;
    const batch = [
      { ...page, path: '/atomic/ok' },
      { ...page, path: '/atomic/big', body_md: '\u4e00'.repeat(400_000) },
    ];
    expect((await post(batch, TOKEN)).response.status).toBe(400);
    expect(await getPage(operator(), '/atomic/ok')).toBeNull();
    expect((await listAudit(operator(), 100)).length).toBe(before);
  });

  it('audits each imported page with its own id (F11)', async () => {
    await post([{ ...page, path: '/audited' }, { ...page, path: '/audited-two' }], TOKEN);
    const rows = await listAudit(operator(), 100);
    for (const path of ['/audited', '/audited-two']) {
      const imported = await getPage(operator(), path);
      const row = rows.find((entry) => entry.action === 'operator_import' && entry.detail_json?.includes(`"${path}"`));
      // D1 does not carry last_insert_rowid() across batch statements: each row must name its own revision.
      expect(row).toMatchObject({ page_id: imported!.id, revision_id: imported!.revision_id, to_level: 2, from_level: null });
    }
  });
});
