import type { APIRoute } from 'astro';

import source from './edit-client.js?raw';

/**
 * The editor's browser script, served from same origin so `script-src 'self'`
 * covers it: an external script needs no CSP hash, so a Starlight upgrade can
 * never silently break editing (§8).
 */
export const GET: APIRoute = () =>
  new Response(source, {
    headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache' },
  });
