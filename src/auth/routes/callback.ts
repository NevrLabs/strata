import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';

import { displayName, mapClearance } from '../claims';
import { authConfig } from '../config';
import {
  SESSION_COOKIE,
  TX_COOKIE,
  clearCookie,
  readCookie,
  seal,
  serializeCookie,
  unseal,
} from '../cookies';
import { exchangeCode, verifyIdToken } from '../oidc';
import { SESSION_IDLE_SECONDS, SESSION_MAX_SECONDS, createSession } from '../sessions';

interface TxState {
  state: string;
  nonce: string;
  verifier: string;
  expires: number;
  next: string;
}

const ACCESS_FALLBACK_SECONDS = 300;

function failed(): Response {
  return new Response('Sign-in failed', { status: 400, headers: { 'set-cookie': clearCookie(TX_COOKIE) } });
}

/** Finish the BFF sign-in: exchange the code, verify the ID token, mint a session. */
export const GET: APIRoute = async ({ request }) => {
  const cfg = authConfig(env);
  if (!cfg) return new Response('Sign-in is not configured', { status: 503 });

  const url = new URL(request.url);
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  const cookie = readCookie(request, TX_COOKIE);
  const tx = cookie ? await unseal<TxState>(cfg.sessionSecret, cookie) : null;
  const now = Math.floor(Date.now() / 1000);

  if (!code || !state || !tx || tx.expires <= now || tx.state !== state) return failed();

  let identity;
  try {
    const tokens = await exchangeCode(cfg, {
      code,
      verifier: tx.verifier,
      redirectUri: `${url.origin}/_strata/callback`,
    });
    if (!tokens.id_token) throw new Error('no id_token');
    const claims = await verifyIdToken(cfg, tokens.id_token, { nonce: tx.nonce });
    const sub = claims.sub;
    if (typeof sub !== 'string' || !sub) throw new Error('no sub');
    const { clearance, perms } = mapClearance(claims, cfg.mapping);
    identity = {
      sub,
      name: displayName(claims),
      clearance,
      perms,
      idToken: tokens.id_token,
      refreshToken: tokens.refresh_token,
      accessExp: now + (typeof tokens.expires_in === 'number' ? tokens.expires_in : ACCESS_FALLBACK_SECONDS),
    };
  } catch {
    return failed();
  }

  const deadline = now + SESSION_MAX_SECONDS;
  let id: string;
  try {
    id = await createSession(env, {
      sub: identity.sub,
      name: identity.name,
      clearance: identity.clearance,
      perms: identity.perms,
      refreshEnc: identity.refreshToken
        ? await seal(cfg.sessionSecret, { refresh_token: identity.refreshToken, deadline })
        : null,
      idTokenEnc: await seal(cfg.sessionSecret, identity.idToken),
      accessExp: identity.accessExp,
      expiresAt: Math.min(now + SESSION_IDLE_SECONDS, deadline),
    });
  } catch {
    return new Response('Session store is unavailable', { status: 503 });
  }

  const headers = new Headers({ location: tx.next });
  headers.append('set-cookie', serializeCookie(SESSION_COOKIE, id, SESSION_IDLE_SECONDS));
  headers.append('set-cookie', clearCookie(TX_COOKIE));
  return new Response(null, { status: 302, headers });
};
