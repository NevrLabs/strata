import { defineMiddleware } from 'astro:middleware';
import { env } from 'cloudflare:workers';

import { resolveReader } from './auth';
import { CSP } from './csp';

export const onRequest = defineMiddleware(async (context, next) => {
  // §2: the one Reader per request; anonymous when sign-in is not configured.
  // Routes that need IdP settings (P3's forced refresh before a level drop) get
  // the same env, so no plugin route has to import the Workers module (K1).
  context.locals.env = env;
  context.locals.reader = await resolveReader(context.request, env, context.locals.cfContext as ExecutionContext);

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
