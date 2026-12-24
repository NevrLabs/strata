import type { APIContext } from 'astro';

import type { Reader } from '../../src/store/types';

/**
 * The slice of `APIContext` the endpoints use. Handlers stay plain functions, so
 * the HTTP surface is testable without a running Worker.
 */
export function fakeContext(options: {
  reader: Reader;
  params?: Record<string, string>;
  url?: string;
  method?: string;
  body?: unknown;
  /** Sent as the request body verbatim, instead of `body` (which is JSON-encoded). */
  rawBody?: string;
  /** A streamed request body (chunked, no Content-Length). */
  streamBody?: ReadableStream<Uint8Array>;
  headers?: Record<string, string>;
}): { context: APIContext; rewrites: string[] } {
  const url = new URL(options.url ?? 'https://strata.test/');
  const rewrites: string[] = [];
  const headers = { ...(options.headers ?? {}) };
  // `rawBody`: the bytes as sent, for a body that is not JSON (a malformed push).
  const body =
    options.streamBody ??
    options.rawBody ??
    (options.body === undefined ? undefined : JSON.stringify(options.body));
  if (body !== undefined && options.streamBody === undefined) headers['content-type'] = 'application/json';
  const request = new Request(url, {
    method: options.method ?? 'GET',
    body,
    headers,
  });

  const context = {
    params: options.params ?? {},
    locals: { reader: options.reader },
    request,
    url,
    rewrite: async (to: string) => {
      rewrites.push(to);
      return new Response('rewritten to ' + to, { status: 404 });
    },
  } as unknown as APIContext;

  return { context, rewrites };
}
