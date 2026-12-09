import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';

import { authConfig } from '../config';
import { TX_COOKIE, b64u, randomToken, seal, serializeCookie, sha256 } from '../cookies';
import { safeNext } from '../http';
import { discovery } from '../oidc';

const TX_SECONDS = 600;

/** Start the BFF sign-in: PKCE S256, state and nonce sealed into a 10-minute cookie. */
export const GET: APIRoute = async ({ request }) => {
  const cfg = authConfig(env);
  if (!cfg) return new Response('Sign-in is not configured', { status: 503 });

  const url = new URL(request.url);
  const state = randomToken(16);
  const nonce = randomToken(16);
  const verifier = randomToken(32);
  const challenge = b64u(await sha256(verifier));

  let doc;
  try {
    doc = await discovery(cfg.issuer);
  } catch {
    return new Response('Identity provider is unavailable', { status: 503 });
  }

  const tx = await seal(cfg.sessionSecret, {
    state,
    nonce,
    verifier,
    expires: Math.floor(Date.now() / 1000) + TX_SECONDS,
    next: safeNext(url.searchParams.get('next')),
  });

  const authorize = new URL(doc.authorization_endpoint);
  authorize.searchParams.set('client_id', cfg.clientId);
  authorize.searchParams.set('redirect_uri', `${url.origin}/_strata/callback`);
  authorize.searchParams.set('response_type', 'code');
  authorize.searchParams.set('scope', cfg.scopes);
  authorize.searchParams.set('state', state);
  authorize.searchParams.set('nonce', nonce);
  authorize.searchParams.set('code_challenge', challenge);
  authorize.searchParams.set('code_challenge_method', 'S256');

  return new Response(null, {
    status: 302,
    headers: {
      location: authorize.toString(),
      'set-cookie': serializeCookie(TX_COOKIE, tx, TX_SECONDS),
    },
  });
};
