import { defineMiddleware } from 'astro:middleware';

import { anonymousReader, type Reader } from './store/types';

/**
 * The seam with P2. `src/auth/index.ts` will export the real resolver; until
 * then every request is anonymous, which §2 treats as clearance 1.
 */
async function resolveReader(request: Request): Promise<Reader> {
  void request;
  return anonymousReader;
}

/** Inline scripts in the rendered page: `<script>` without a `src`. */
const INLINE_SCRIPT = /<script(?![^>]*\ssrc\s*=)[^>]*>([\s\S]*?)<\/script>/gi;

const sha256 = async (value: string): Promise<string> => {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return `'sha256-${btoa(String.fromCharCode(...new Uint8Array(digest)))}'`;
};

/**
 * K4/§8: `script-src` carries the hashes of the inline scripts this response
 * actually contains, so `'unsafe-inline'` is gone and nothing Starlight emits is
 * blocked. Astro 7 computes these for prerendered pages only, and every page
 * here is server-rendered, so the response's own body is the authority.
 */
async function scriptHashes(html: string): Promise<string[]> {
  const hashes = new Set<string>();
  for (const match of html.matchAll(INLINE_SCRIPT)) hashes.add(await sha256(match[1]));
  return [...hashes];
}

/** The inline script set is fixed by Starlight's layout, so a body-less response
 *  (`HEAD`) can reuse the last set this isolate computed instead of shipping an
 *  empty `script-src`. */
let lastHashes: string[] = [];

const policy = (hashes: string[]): string =>
  [
    "default-src 'self'",
    ['script-src', "'self'", ...hashes].join(' '),
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "frame-ancestors 'none'",
    "form-action 'self'",
    "base-uri 'none'",
    "object-src 'none'",
  ].join('; ');

export const onRequest = defineMiddleware(async (context, next) => {
  context.locals.reader = await resolveReader(context.request);

  const response = await next();

  // K5: nothing rendered from D1 is ever cached.
  if (!response.headers.has('Cache-Control')) response.headers.set('Cache-Control', 'private, no-store');
  if (!response.headers.has('Referrer-Policy')) response.headers.set('Referrer-Policy', 'no-referrer');

  // K10 keeps its own, stricter policy on attachments.
  if (!response.headers.has('X-Content-Type-Options')) response.headers.set('X-Content-Type-Options', 'nosniff');

  if (!response.headers.has('Content-Security-Policy')) {
    const html = response.headers.get('content-type')?.includes('text/html') ? await response.text() : null;
    if (html === null) {
      response.headers.set('Content-Security-Policy', policy([]));
    } else {
      const hashes = await scriptHashes(html);
      if (hashes.length > 0) lastHashes = hashes;
      const headers = new Headers(response.headers);
      headers.set('Content-Security-Policy', policy(hashes.length > 0 ? hashes : lastHashes));
      return new Response(html, { status: response.status, statusText: response.statusText, headers });
    }
  }

  return response;
});
