import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';

import { authConfig } from '../config';
import { SESSION_COOKIE, clearCookie, readCookie, sha256Hex, unseal } from '../cookies';
import { isSameOrigin } from '../http';
import { discovery, revoke } from '../oidc';
import { deleteSession, readSession } from '../sessions';

/**
 * Sign out: delete the session, revoke the refresh token (RFC 7009), then
 * RP-initiated logout with `id_token_hint`. POST only, Origin-checked (K8).
 */
export const POST: APIRoute = async ({ request }) => {
  if (!isSameOrigin(request)) return new Response('Forbidden', { status: 403 });

  const cfg = authConfig(env);
  const cookie = readCookie(request, SESSION_COOKIE);
  const url = new URL(request.url);
  let idToken: string | null = null;

  if (cfg && cookie) {
    const idHash = await sha256Hex(cookie);
    const session = await readSession(env, idHash);
    if (session) {
      await deleteSession(env, idHash);
      const blob = session.refreshEnc
        ? await unseal<{ refresh_token?: string }>(cfg.sessionSecret, session.refreshEnc)
        : null;
      if (blob?.refresh_token) await revoke(cfg, blob.refresh_token).catch(() => undefined);
      idToken = session.idTokenEnc ? await unseal<string>(cfg.sessionSecret, session.idTokenEnc) : null;
    }
  }

  const headers = new Headers({ 'content-type': 'text/html; charset=utf-8' });
  headers.append('set-cookie', clearCookie(SESSION_COOKIE));

  let location = '/';
  if (cfg && idToken) {
    try {
      const doc = await discovery(cfg.issuer);
      if (doc.end_session_endpoint) {
        const end = new URL(doc.end_session_endpoint);
        end.searchParams.set('id_token_hint', idToken);
        end.searchParams.set('post_logout_redirect_uri', `${url.origin}/`);
        location = end.toString();
      }
    } catch {
      // The IdP is down; the local session is already gone.
    }
  }

  // A 302 here would be blocked by the page's `form-action 'self'` once it
  // points at the IdP, leaving the IdP session alive (R-P5A M2). A new document
  // that hands off by meta refresh is not bound by the form's CSP, and needs no
  // script, so the §8 hash list is unchanged.
  const safe = escapeHtml(location);
  return new Response(
    `<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=${safe}"><title>Signing out</title><p><a href="${safe}">Continue signing out</a></p>`,
    { status: 200, headers },
  );
};

const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
