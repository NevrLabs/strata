import { defineMiddleware } from 'astro:middleware';

import { anonymousReader } from './store/types';

export const onRequest = defineMiddleware(async (context, next) => {
  // P1 replaces this with session/bearer resolution.
  context.locals.reader = anonymousReader;

  const response = await next();

  // K5 + K4. Astro 7's `security.csp` only emits a <meta> policy for prerendered
  // pages, and this install renders every page on demand, so the whole policy is a
  // header. Starlight's theme script is inline by design (no flash), and Astro 7 has
  // no runtime nonce/hash API for SSR, so scripts allow 'unsafe-inline' until P1
  // either bundles that script or Astro grows the API.
  response.headers.set(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data:",
      "frame-ancestors 'none'",
      "form-action 'self'",
      "base-uri 'none'",
      "object-src 'none'",
    ].join('; '),
  );
  response.headers.set('X-Content-Type-Options', 'nosniff');
  response.headers.set('Referrer-Policy', 'no-referrer');
  response.headers.set('Cache-Control', 'private, no-store');

  return response;
});
