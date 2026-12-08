import { defineMiddleware } from 'astro:middleware';

import { anonymousReader } from './store/types';

export const onRequest = defineMiddleware(async (context, next) => {
  // P1 replaces this with session/bearer resolution.
  context.locals.reader = anonymousReader;

  const response = await next();

  // Directive set a <meta> CSP cannot carry; Astro's `security.csp` adds the
  // hashed script-src/style-src policy as a meta tag. K5.
  response.headers.set(
    'Content-Security-Policy',
    "frame-ancestors 'none'; form-action 'self'; base-uri 'none'; object-src 'none'",
  );
  response.headers.set('X-Content-Type-Options', 'nosniff');
  response.headers.set('Referrer-Policy', 'no-referrer');
  response.headers.set('Cache-Control', 'private, no-store');

  return response;
});
