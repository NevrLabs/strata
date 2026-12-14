import type { APIRoute } from 'astro';

/**
 * §6: the `home: 'docs'` answer for `/` — today's redirect (`Astro.redirect`
 * in `src/pages/index.astro` until S2 removed it), as an on-demand endpoint so
 * the response passes the registered middleware and carries K5's headers.
 * It reads no binding and no local: there is no capability to hand it.
 */
export const GET: APIRoute = () => new Response(null, { status: 302, headers: { Location: '/docs/' } });
