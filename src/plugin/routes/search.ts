import type { APIRoute } from 'astro';

// P1: LIKE over published revisions' title and body, visibility in the same SQL.
export const GET: APIRoute = () => new Response('[]', { headers: { 'content-type': 'application/json' } });
