import type { APIRoute } from 'astro';

// The competitor's endpoint: a `/` route the plugin did not inject (§6).
export const GET: APIRoute = () => new Response('competitor', { status: 200 });
