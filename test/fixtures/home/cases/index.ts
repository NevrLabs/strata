import type { APIRoute } from 'astro';

// A project endpoint at `/`: not the landing page `home: 'site'` names (§6).
export const GET: APIRoute = () => new Response('endpoint', { status: 200 });
