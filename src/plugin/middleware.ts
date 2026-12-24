import { defineMiddleware } from 'astro:middleware';
import { env } from 'cloudflare:workers';

import { refreshNow, resolveReader } from '../auth';
import { CSP } from '../csp';
import { levelsFit } from '../store/levels';

/**
 * G1's startup check. A mismatch is re-checked (one cheap SELECT) because it is
 * the pathological case; a pass is cached for the isolate's life.
 */
let ladderOk = false;
const levelsReady = async (): Promise<boolean> => ladderOk || (ladderOk = await levelsFit());

export const onRequest = defineMiddleware(async (context, next) => {
  // §2: the one Reader per request; anonymous when sign-in is not configured.
  // K1: routes get the capability, never the env (which holds the secrets).
  context.locals.refreshNow = () => refreshNow(context.request, env);
  context.locals.reader = await resolveReader(context.request, env);

  // G1: never serve pages the install's ladder can no longer classify.
  const response = (await levelsReady())
    ? await next()
    : new Response('Classification levels do not match the stored pages', { status: 503 });

  // K5: nothing rendered from D1 is ever cached.
  if (!response.headers.has('Cache-Control')) response.headers.set('Cache-Control', 'private, no-store');
  // `same-origin`, not `no-referrer`: under `no-referrer` Chromium sends
  // `Origin: null` on same-site form POSTs, and the K8 check refuses sign-out
  // (R-P5A M1). Cross-origin requests still get no referrer.
  if (!response.headers.has('Referrer-Policy')) response.headers.set('Referrer-Policy', 'same-origin');

  // K10 keeps its own, stricter policy on attachments.
  if (!response.headers.has('X-Content-Type-Options')) response.headers.set('X-Content-Type-Options', 'nosniff');
  // §8: a fixed policy, never derived from the body, so an injected script stays blocked.
  if (!response.headers.has('Content-Security-Policy')) response.headers.set('Content-Security-Policy', CSP);

  // F1 (§11, O16): the HTML page advertises its Markdown twin with the §8
  // header block; the CSP above is the same fixed policy before and after (K4).
  // The page route is the only 200 under /docs/ that is not a `.md` twin, and
  // the bare `/docs` is the root page (its twin is `/docs/.md`, r5041293681).
  const pathname = context.url.pathname;
  const twin =
    pathname === '/docs'
      ? '/docs/.md'
      : pathname.startsWith('/docs/') && !pathname.endsWith('.md')
        ? `${pathname}.md`
        : null;
  if (response.status === 200 && twin !== null) {
    response.headers.set('Link', `<${twin}>; rel="alternate"; type="text/markdown"`);
  }

  return response;
});
