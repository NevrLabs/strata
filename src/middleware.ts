import { defineMiddleware } from 'astro:middleware';

import { CSP } from './csp';
import { anonymousReader, type Reader } from './store/types';

/**
 * The seam with P2. `src/auth/index.ts` will export the real resolver; until
 * then every request is anonymous, which §2 treats as clearance 1.
 */
async function resolveReader(request: Request): Promise<Reader> {
  void request;
  return anonymousReader;
}

export const onRequest = defineMiddleware(async (context, next) => {
  context.locals.reader = await resolveReader(context.request);

  const response = await next();

  // K5: nothing rendered from D1 is ever cached.
  if (!response.headers.has('Cache-Control')) response.headers.set('Cache-Control', 'private, no-store');
  if (!response.headers.has('Referrer-Policy')) response.headers.set('Referrer-Policy', 'no-referrer');

  // K10 keeps its own, stricter policy on attachments.
  if (!response.headers.has('X-Content-Type-Options')) response.headers.set('X-Content-Type-Options', 'nosniff');
  // §8: a fixed policy, never derived from the body, so an injected script stays blocked.
  if (!response.headers.has('Content-Security-Policy')) response.headers.set('Content-Security-Policy', CSP);

  return response;
});
