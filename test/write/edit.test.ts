import { describe, expect, it } from 'vitest';

import { POST as preview } from '../../src/plugin/routes/edit-preview';
import { POST as write } from '../../src/plugin/routes/edit-write';
import { editorView } from '../../src/plugin/reads';
import { listAudit } from '../../src/store/audit';
import { getPage } from '../../src/store/pages';
import { anonymousReader, type Reader } from '../../src/store/types';
import { editorTarget, publishRevision, saveRevision } from '../../src/store/write';
import { operator, readerAt, seed, writer } from '../store/fixtures';
import { fakeContext } from '../http/context';

const ORIGIN = { origin: 'https://strata.test' };

interface Body {
  action: string;
  title?: string;
  level?: number;
  order?: number;
  description?: string;
  body_md?: string;
  base_revision_id?: number | null;
  base_published_revision_id?: number | null;
  revision_id?: number | null;
}

const post = async (path: string, body: Body, reader: Reader = writer(1), headers: Record<string, string> = ORIGIN) => {
  const { context, rewrites } = fakeContext({
    reader,
    method: 'POST',
    url: 'https://strata.test/_strata/edit/write' + path,
    params: { path: path.replace(/^\//, '') },
    body,
    headers,
  });
  return { response: await write(context), rewrites };
};

const json = async <T>(response: Response): Promise<T> => (await response.json()) as T;

const head = async (reader: Reader, path = '/public') => (await editorTarget(reader, path))!.head_revision_id!;

describe('editor write route (§6, K8, K9)', () => {
  it('refuses a POST from another origin (K8)', async () => {
    await seed();
    const { response } = await post('/public', { action: 'save', level: 1, body_md: 'x' }, writer(1), {
      origin: 'https://evil.test',
    });
    expect(response.status).toBe(403);

    const { response: noOrigin } = await post('/public', { action: 'save', level: 1 }, writer(1), {});
    expect(noOrigin.status).toBe(403);
  });

  it('saves through the route and leaves the published page alone', async () => {
    await seed();
    const before = await getPage(anonymousReader, '/public');
    const base = await head(writer(1));

    const { response } = await post('/public', {
      action: 'save',
      title: 'Public',
      level: 1,
      order: 1,
      body_md: 'route body',
      base_revision_id: base,
    });

    expect(response.status).toBe(200);
    const saved = await json<{ revision_id: number; created: boolean }>(response);
    expect(saved.created).toBe(false);
    expect(await getPage(anonymousReader, '/public')).toMatchObject({
      revision_id: before!.revision_id,
      body_md: 'A public page.',
    });
    expect((await editorTarget(writer(1), '/public'))?.body_md).toBe('route body');
  });

  it('answers a lost update with 409 and a diff against the head (K9)', async () => {
    await seed();
    const base = await head(writer(1));
    const body = { action: 'save', title: 'Public', level: 1, order: 1, body_md: 'mine', base_revision_id: base };
    expect((await post('/public', body)).response.status).toBe(200);

    const { response } = await post('/public', body);
    expect(response.status).toBe(409);
    const conflict = await json<{ error: string; head: { body_md: string }; diff: { kind: string }[] }>(response);
    expect(conflict.head.body_md).toBe('mine');
    expect(conflict.diff.some((line) => line.kind === 'equal')).toBe(true);
  });

  it('needs page:write and refuses a level above clearance', async () => {
    await seed();
    expect((await post('/public', { action: 'save', level: 1 }, readerAt(4))).response.status).toBe(403);
    expect((await post('/public', { action: 'save', level: 1 }, anonymousReader)).response.status).toBe(403);

    const base = await head(writer(2));
    const tooHigh = { action: 'save', title: 'Public', level: 3, body_md: 'x', base_revision_id: base };
    expect((await post('/public', tooHigh, writer(2))).response.status).toBe(403);
  });

  it('refuses a level drop for a user until the IdP re-checks them (§6)', async () => {
    await seed();
    const classifier: Reader = { kind: 'user', sub: 'classifier', clearance: 4, perms: ['page:write', 'page:classify'] };
    // /internal sits at level 2, so 2 → 1 is a drop.
    const base = await head(classifier, '/internal');

    // No capability to re-check with (no `locals.refreshNow` in this harness) → fail closed.
    const { response } = await post(
      '/internal',
      { action: 'save', title: 'Internal', level: 1, body_md: 'x', base_revision_id: base },
      classifier,
    );
    expect(response.status).toBe(403);
    expect((await editorTarget(classifier, '/internal'))?.level).toBe(2);
  });

  it('refuses a drop when the forced re-check lowers clearance (§6, F14)', async () => {
    await seed();
    const classifier: Reader = { kind: 'user', sub: 'classifier', clearance: 4, perms: ['page:write', 'page:classify'] };
    const base = await head(classifier, '/internal');
    const { context } = fakeContext({
      reader: classifier,
      method: 'POST',
      url: 'https://strata.test/_strata/edit/write/internal',
      params: { path: 'internal' },
      body: { action: 'save', title: 'Internal', level: 1, body_md: 'x', base_revision_id: base },
      headers: ORIGIN,
    });
    // The IdP now says clearance 1: it cannot hold a level-2 page, let alone drop it.
    context.locals.refreshNow = async () => ({
      kind: 'user',
      sub: 'classifier',
      clearance: 1,
      perms: ['page:write', 'page:classify'],
    });

    const response = await write(context);
    expect(response.status).toBe(403);
    expect((await editorTarget(classifier, '/internal'))?.level).toBe(2);
  });

  it('refuses an agent bearer with page:* and a valid Origin, writing nothing (F1)', async () => {
    await seed();
    const agent: Reader = {
      kind: 'agent',
      sub: 'agent',
      clearance: 4,
      perms: ['page:write', 'page:classify', 'space:manage'],
    };
    const base = await head(writer(1));
    const before = (await listAudit(operator(), 500)).length;

    expect(
      (await post('/public', { action: 'save', title: 'x', level: 1, body_md: 'x', base_revision_id: base }, agent))
        .response.status,
    ).toBe(403);
    expect((await post('/public', { action: 'publish', revision_id: base }, agent)).response.status).toBe(403);
    expect((await post('/public', { action: 'archive' }, agent)).response.status).toBe(403);

    // Nothing written: no revision, no audit row, the head is unchanged.
    expect((await listAudit(operator(), 500)).length).toBe(before);
    expect((await editorTarget(writer(1), '/public'))?.head_revision_id).toBe(base);
  });

  it('audits the head a 409 shows, and nothing below the top level (K12, F4)', async () => {
    await seed();
    const reads = async (pageId: number) =>
      (await listAudit(operator(), 500)).filter((row) => row.action === 'read' && row.page_id === pageId).length;

    // A level-1 conflict body is not a top-level read.
    const low = await saveRevision(writer(1), {
      path: '/edit-conflict',
      title: 'Conflict',
      level: 1,
      order: 0,
      description: '',
      body_md: 'one',
      base_revision_id: null,
    });
    const lowSave = { action: 'save', title: 'Conflict', level: 1, body_md: 'two', base_revision_id: low.revision_id };
    expect((await post('/edit-conflict', lowSave, writer(1))).response.status).toBe(200);
    expect((await post('/edit-conflict', lowSave, writer(1))).response.status).toBe(409);
    expect(await reads(low.page_id)).toBe(0);

    // /secret is level 4: its conflict body is a top-level read.
    const secret = (await getPage(operator(), '/secret'))!;
    const secretBase = await head(operator(), '/secret');
    const secretSave = { action: 'save', title: 'Secret', level: 4, body_md: 'one', base_revision_id: secretBase };
    expect((await post('/secret', secretSave, operator())).response.status).toBe(200);
    expect((await post('/secret', secretSave, operator())).response.status).toBe(409);
    expect(await reads(secret.id)).toBe(1);
  });

  it('audits the editor’s top-level read once, never a lower level or HEAD (K12, F4)', async () => {
    await seed();
    const { context } = fakeContext({ reader: operator(), url: 'https://strata.test/_strata/edit/secret' });
    const secret = (await getPage(operator(), '/secret'))!;
    const reads = async () =>
      (await listAudit(operator(), 500)).filter((row) => row.action === 'read' && row.page_id === secret.id).length;

    expect((await editorView(context.locals, 'GET', '/public')).target).not.toBeNull();
    const start = await reads();
    expect((await editorView(context.locals, 'HEAD', '/secret')).target).not.toBeNull();
    expect(await reads()).toBe(start);
    expect((await editorView(context.locals, 'GET', '/secret')).target).not.toBeNull();
    expect(await reads()).toBe(start + 1);
  });

  it('marks a visible page with a hidden head as blind, and a new path as new (F5)', async () => {
    await seed();
    const classifier: Reader = { kind: 'user', sub: 'classifier', clearance: 4, perms: ['page:write', 'page:classify'] };
    const page = await saveRevision(writer(1), {
      path: '/editor-blind',
      title: 'Blind',
      level: 1,
      order: 0,
      description: '',
      body_md: 'published',
      base_revision_id: null,
    });
    await publishRevision(writer(1), {
      path: '/editor-blind',
      revision_id: page.revision_id,
      base_published_revision_id: null,
    });
    // A higher-level draft head over a visible published revision.
    await saveRevision(classifier, {
      path: '/editor-blind',
      title: 'Blind',
      level: 2,
      order: 0,
      description: '',
      body_md: 'hidden head',
      base_revision_id: page.revision_id,
    });

    const { context } = fakeContext({ reader: writer(1), url: 'https://strata.test/_strata/edit/editor-blind' });
    const view = await editorView(context.locals, 'GET', '/editor-blind');
    expect(view.target).toBeNull();
    expect(view.blind).toBe(true);
    expect((await editorView(context.locals, 'GET', '/editor-new')).blind).toBe(false);
  });

  it('publishes and archives through the route', async () => {
    await seed();
    const base = await head(writer(1));
    const saved = await json<{ revision_id: number }>(
      (
        await post('/public', {
          action: 'save',
          title: 'Public, published',
          level: 1,
          order: 1,
          body_md: 'live',
          base_revision_id: base,
        })
      ).response,
    );

    const published = await post('/public', {
      action: 'publish',
      revision_id: saved.revision_id,
      base_published_revision_id: (await getPage(anonymousReader, '/public'))!.revision_id,
    });
    expect(published.response.status).toBe(200);
    expect(await getPage(anonymousReader, '/public')).toMatchObject({ body_md: 'live', title: 'Public, published' });

    // Archiving keeps its own permission: page:write alone is not enough.
    expect((await post('/public', { action: 'archive' })).response.status).toBe(403);
    const manager: Reader = { kind: 'user', sub: 'manager', clearance: 4, perms: ['page:write', 'space:manage'] };
    expect((await post('/public', { action: 'archive' }, manager)).response.status).toBe(200);
    expect(await getPage(anonymousReader, '/public')).toBeNull();

    const rows = await listAudit(operator());
    expect(rows.filter((row) => row.action === 'archive')).toHaveLength(1);
  });

  it('answers an unknown action with 400', async () => {
    await seed();
    const { response } = await post('/public', { action: 'delete everything' });
    expect(response.status).toBe(400);
  });
});

describe('preview route (§6)', () => {
  const previewPost = async (body: unknown, reader: Reader = writer(1), headers: Record<string, string> = ORIGIN) => {
    const { context } = fakeContext({
      reader,
      method: 'POST',
      url: 'https://strata.test/_strata/edit/preview',
      body,
      headers,
    });
    return preview(context);
  };

  it('renders stored Markdown with the page renderer', async () => {
    await seed();
    const response = await previewPost({ path: '/public', body_md: '# Title\n\n[a link](/docs/internal)' });

    expect(response.status).toBe(200);
    const { html } = await json<{ html: string }>(response);
    expect(html).toContain('<h1 id="title">Title</h1>');
  });

  it('refuses a cross-origin POST and a reader without page:write', async () => {
    await seed();
    expect((await previewPost({ path: '/public', body_md: 'x' }, writer(1), { origin: 'https://evil.test' })).status).toBe(
      403,
    );
    expect((await previewPost({ path: '/public', body_md: 'x' }, anonymousReader)).status).toBe(403);
  });
});
