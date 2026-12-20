import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

import { createAttachment, readAttachment } from '../../src/store/attachments';
import { importPages } from '../../src/store/import';
import { getPage } from '../../src/store/pages';
import { anonymousReader } from '../../src/store/types';
import { archive } from '../archive';
import { operator, readerAt, seed } from './fixtures';

const put = (key: string) => env.FILES.put(key, 'bytes');

describe('attachments (§2, K13)', () => {
  it('hides an attachment whose page the reader cannot see', async () => {
    await seed();
    const internal = await getPage(readerAt(2), '/internal');
    await put('1/internal/diagram.png');
    const id = await createAttachment(operator(), internal!.id, {
      r2Key: 'internal/diagram.png',
      sniffedType: 'image/png',
      bytes: 5,
      sha256: 'x',
    });

    expect(await readAttachment(anonymousReader, id)).toBeNull();
    expect(await readAttachment(readerAt(2), id)).not.toBeNull();
    expect(await readAttachment(readerAt(2), id + 1000)).toBeNull();
  });

  it('hides the attachment again when the page level is raised (K13)', async () => {
    await seed();
    const page = await getPage(readerAt(2), '/internal');
    await put('1/raised/photo.png');
    const id = await createAttachment(operator(), page!.id, {
      r2Key: 'raised/photo.png',
      sniffedType: 'image/png',
      bytes: 5,
      sha256: 'y',
    });
    expect(await readAttachment(readerAt(2), id)).not.toBeNull();

    await importPages(operator(), [{ path: '/internal', title: 'Internal', level: 4, body_md: 'raised' }]);

    expect(await readAttachment(readerAt(2), id)).toBeNull();
    expect(await readAttachment(readerAt(4), id)).not.toBeNull();
  });

  it('hides the attachment of a draft from readers without page:write', async () => {
    await importPages(operator(), [{ path: '/gone', title: 'Gone', level: 1, draft: true, body_md: 'x' }]);
    const draft = await getPage(operator(), '/gone');
    await put('1/gone/a.png');
    const id = await createAttachment(operator(), draft!.id, {
      r2Key: 'gone/a.png',
      sniffedType: 'image/png',
      bytes: 5,
      sha256: 'z',
    });

    expect(await readAttachment(anonymousReader, id)).toBeNull();
  });

  it('hides the attachment when its page is archived (K13)', async () => {
    await seed();
    const internal = await getPage(readerAt(2), '/internal');
    await put('1/internal/archived.png');
    const id = await createAttachment(operator(), internal!.id, {
      r2Key: 'internal/archived.png',
      sniffedType: 'image/png',
      bytes: 5,
      sha256: 'a',
    });
    expect(await readAttachment(readerAt(2), id)).not.toBeNull();

    await archive('/internal');
    expect(await readAttachment(readerAt(2), id)).toBeNull();
    expect(await readAttachment(operator(), id)).toBeNull();
  });
});
