/**
 * R2 — the control plane's operator BFF (design v0.8 §3.1 550-551, §5, L12;
 * §11 R2). The site's `src/auth/routes/*` are the model and stay untouched:
 * `/login`, `/callback` and `/logout` are the operator's session; `/cli/token`
 * is the CLI's exchange — the loopback's one-time code bound to its PKCE
 * challenge and its `code_verifier`, no cookie and no bearer.
 */
import { CLI_BEARER_TTL_SECONDS, mintCliBearer } from '../auth/cli-bearer';
import { displayName, mapClearance } from '../auth/claims';
import { authConfig } from '../auth/config';
import {
  SESSION_COOKIE,
  TX_COOKIE,
  b64u,
  clearCookie,
  randomToken,
  readCookie,
  seal,
  serializeCookie,
  sha256,
  sha256Hex,
  unseal,
} from '../auth/cookies';
import { isSameOrigin } from '../auth/http';
import { discovery, exchangeCode, revoke, verifyIdToken } from '../auth/oidc';
import { SESSION_IDLE_SECONDS, SESSION_MAX_SECONDS, createSession, deleteSession, readSession } from '../auth/sessions';
import { CLI_CODE_TTL_SECONDS, cliCodePerms, issueCliCode, spendCliCode } from '../store/registry/cli-codes';
import { seedOperators } from '../store/registry/operators';
import { systemActor, type Operator } from '../store/registry/types';

import { constantTimeEqual, isRegistryPerm, operatorFor, operatorFromCookie } from './auth';
import type { ControlEnv } from './env';
import { jsonResponse, methodNotAllowed, textResponse } from './http';

const TX_SECONDS = 600;
const ACCESS_FALLBACK_SECONDS = 300;
const CONTROL_HOME = '/_strata/c/';

/** D6: `STRATA_OPERATORS` is a comma-separated list of subs; unset → nothing is seeded. */
export function operatorSubs(configured: string | undefined): string[] {
  return (configured ?? '')
    .split(',')
    .map((sub) => sub.trim())
    .filter((sub) => sub !== '');
}

/**
 * D6 (G1): the Worker seeds once per isolate, lazily, at the operator lookup
 * point — the sign-in paths that need an operator, never before a refused
 * request (K15: nothing written on refusal). A failed seed clears the promise
 * so a later request can try again.
 */
let seeded: Promise<unknown> | null = null;
function ensureOperators(env: ControlEnv): Promise<unknown> {
  if (!seeded) {
    const subs = operatorSubs(env.STRATA_OPERATORS);
    seeded =
      subs.length === 0
        ? Promise.resolve()
        : seedOperators(systemActor, subs).catch((error: unknown) => {
            seeded = null;
            throw error;
          });
  }
  return seeded;
}

/** G6: the trusted public origin for IdP-facing URLs, else the request's; malformed → null (503). */
function publicOrigin(request: Request, env: ControlEnv): string | null {
  const configured = env.STRATA_PUBLIC_ORIGIN;
  if (configured === undefined) return new URL(request.url).origin;
  const value = configured.trim();
  if (value === '') return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.username !== '' || url.password !== '') return null;
  if (url.pathname !== '/' || url.search !== '' || url.hash !== '') return null;
  return url.origin;
}

interface CliTx {
  challenge: string;
  redirect: string;
}

interface TxState {
  state: string;
  nonce: string;
  verifier: string;
  expires: number;
  next: string;
  cli: CliTx | null;
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
const CHALLENGE = /^[A-Za-z0-9_-]{43,128}$/;

/**
 * D4: the only redirect target accepted is a loopback callback —
 * `http://127.0.0.1:<port>/callback`, `http://[::1]:<port>/callback` or
 * `http://localhost:<port>/callback`; anything else would be an open redirect.
 */
export function loopbackCallback(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:') return null;
  if (!LOOPBACK_HOSTS.has(url.hostname)) return null;
  if (url.port === '' || url.pathname !== '/callback') return null;
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') return null;
  return url.toString();
}

function loopbackWithCode(redirect: string, code: string): string {
  const url = new URL(redirect);
  url.searchParams.set('code', code);
  return url.toString();
}

async function issueCodeFor(input: {
  challenge: string;
  sessionId: string;
  sub: string;
  perms: readonly string[];
}): Promise<string> {
  return issueCliCode(systemActor, {
    challenge: input.challenge,
    sessionIdHash: await sha256Hex(input.sessionId),
    sub: input.sub,
    perms: input.perms.filter(isRegistryPerm),
    expiresAt: Math.floor(Date.now() / 1000) + CLI_CODE_TTL_SECONDS,
  });
}

function failed(): Response {
  return new Response('Sign-in failed', { status: 400, headers: { 'set-cookie': clearCookie(TX_COOKIE) } });
}

/** `GET /_strata/c/login` — the BFF start, or (with a live operator session) the CLI's renewal. */
export async function login(request: Request, env: ControlEnv): Promise<Response> {
  if (request.method !== 'GET') return methodNotAllowed('GET');
  const cfg = authConfig(env);
  if (!cfg) return textResponse('Sign-in is not configured', 503);
  const origin = publicOrigin(request, env);
  if (origin === null) return textResponse('Sign-in is not configured', 503);

  const url = new URL(request.url);
  const challenge = url.searchParams.get('code_challenge');
  const redirect = url.searchParams.get('redirect_uri');
  let cli: CliTx | null = null;
  if (challenge !== null || redirect !== null) {
    if (challenge === null || !CHALLENGE.test(challenge)) {
      return jsonResponse({ error: 'code_challenge must be 43-128 base64url characters' }, 400);
    }
    const loopback = redirect === null ? null : loopbackCallback(redirect);
    if (loopback === null) {
      return jsonResponse({ error: 'redirect_uri must be a loopback callback' }, 400);
    }
    cli = { challenge, redirect: loopback };
  }

  // L12 / D4: a live operator session answers the CLI's /login without the IdP:
  // the browser is sent straight to the loopback with a fresh code.
  if (cli) {
    await ensureOperators(env);
    const operator = await operatorFromCookie(request, env);
    const sessionId = readCookie(request, SESSION_COOKIE);
    if (operator?.sub && sessionId) {
      const code = await issueCodeFor({
        challenge: cli.challenge,
        sessionId,
        sub: operator.sub,
        perms: operator.perms,
      });
      return new Response(null, { status: 302, headers: { location: loopbackWithCode(cli.redirect, code) } });
    }
  }

  let doc;
  try {
    doc = await discovery(cfg.issuer);
  } catch {
    return textResponse('Identity provider is unavailable', 503);
  }

  const state = randomToken(16);
  const nonce = randomToken(16);
  const verifier = randomToken(32);
  const challenge_ = b64u(await sha256(verifier));
  const tx = await seal(cfg.sessionSecret, {
    state,
    nonce,
    verifier,
    expires: Math.floor(Date.now() / 1000) + TX_SECONDS,
    next: CONTROL_HOME,
    cli,
  } satisfies TxState);

  const authorize = new URL(doc.authorization_endpoint);
  authorize.searchParams.set('client_id', cfg.clientId);
  authorize.searchParams.set('redirect_uri', `${origin}/_strata/c/callback`);
  authorize.searchParams.set('response_type', 'code');
  authorize.searchParams.set('scope', cfg.scopes);
  authorize.searchParams.set('state', state);
  authorize.searchParams.set('nonce', nonce);
  authorize.searchParams.set('code_challenge', challenge_);
  authorize.searchParams.set('code_challenge_method', 'S256');

  return new Response(null, {
    status: 302,
    headers: {
      location: authorize.toString(),
      'set-cookie': serializeCookie(TX_COOKIE, tx, TX_SECONDS),
    },
  });
}

/** `GET /_strata/c/callback` — the IdP's one registered redirect URI. */
export async function callback(request: Request, env: ControlEnv): Promise<Response> {
  if (request.method !== 'GET') return methodNotAllowed('GET');
  const cfg = authConfig(env);
  if (!cfg) return textResponse('Sign-in is not configured', 503);
  const origin = publicOrigin(request, env);
  if (origin === null) return textResponse('Sign-in is not configured', 503);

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
      redirectUri: `${origin}/_strata/c/callback`,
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

  // D5: a CLI login mints for an operator only — a role without a row is not one.
  let operator: Operator | null = null;
  if (tx.cli) {
    await ensureOperators(env);
    operator = await operatorFor(identity.sub, identity.perms);
  }
  if (tx.cli && !operator) {
    return new Response('Not an operator', {
      status: 403,
      headers: { 'content-type': 'text/plain; charset=utf-8', 'set-cookie': clearCookie(TX_COOKIE) },
    });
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
    return textResponse('Session store is unavailable', 503);
  }

  const headers = new Headers();
  if (tx.cli && operator?.sub) {
    const issued = await issueCodeFor({
      challenge: tx.cli.challenge,
      sessionId: id,
      sub: operator.sub,
      perms: operator.perms,
    });
    headers.set('location', loopbackWithCode(tx.cli.redirect, issued));
  } else {
    headers.set('location', tx.next || CONTROL_HOME);
  }
  headers.append('set-cookie', serializeCookie(SESSION_COOKIE, id, SESSION_IDLE_SECONDS));
  headers.append('set-cookie', clearCookie(TX_COOKIE));
  return new Response(null, { status: 302, headers });
}

/** `POST /_strata/c/logout` — POST only, same-origin (K8); deletes the session and revokes the refresh token. */
export async function logout(request: Request, env: ControlEnv): Promise<Response> {
  if (request.method !== 'POST') return methodNotAllowed('POST');
  // K8 behind the TLS proxy (H1): the browser's origin is the trusted public
  // origin, not the cleartext listener's request URL; a malformed setting is
  // the 503 the other routes answer.
  const origin = publicOrigin(request, env);
  if (origin === null) return textResponse('Sign-in is not configured', 503);
  if (!isSameOrigin(request, origin)) return textResponse('Forbidden', 403);

  const cfg = authConfig(env);
  const cookie = readCookie(request, SESSION_COOKIE);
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

  let location = CONTROL_HOME;
  if (cfg && idToken) {
    try {
      const doc = await discovery(cfg.issuer);
      if (doc.end_session_endpoint) {
        const end = new URL(doc.end_session_endpoint);
        end.searchParams.set('id_token_hint', idToken);
        end.searchParams.set('post_logout_redirect_uri', `${origin}${CONTROL_HOME}`);
        location = end.toString();
      }
    } catch {
      // The IdP is down; the local session is already gone.
    }
  }

  // A 302 to the IdP would be blocked by `form-action 'self'`; a meta refresh
  // hands off without a script (the site's R-P5A M2 fix).
  const safe = escapeHtml(location);
  return new Response(
    `<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=${safe}"><title>Signing out</title><p><a href="${safe}">Continue signing out</a></p>`,
    { status: 200, headers },
  );
}

const escapeHtml = (value: string): string => value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

/**
 * `POST /_strata/c/cli/token` (L12, D4): `{code, code_verifier}`, JSON; no
 * cookie read, no bearer read. The code is spent on every outcome; a wrong
 * verifier or an expired code is 400; a match mints the bearer for
 * `CLI_BEARER_TTL_SECONDS`.
 */
export async function cliToken(request: Request, env: ControlEnv): Promise<Response> {
  if (request.method !== 'POST') return methodNotAllowed('POST');

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: 'expected a JSON body' }, 400);
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return jsonResponse({ error: 'expected a JSON object' }, 400);
  }
  const { code, code_verifier: verifier } = body as { code?: unknown; code_verifier?: unknown };
  if (typeof code !== 'string' || code === '') return jsonResponse({ error: 'code is required' }, 400);

  // Spent on every outcome (D4): a malformed verifier must not leave the code
  // live for the right one afterwards.
  const row = await spendCliCode(systemActor, code);
  if (typeof verifier !== 'string' || verifier === '') {
    return jsonResponse({ error: 'code_verifier is required' }, 400);
  }
  const now = Math.floor(Date.now() / 1000);
  if (!row || row.expires_at <= now) return jsonResponse({ error: 'code is not valid' }, 400);

  const bound = b64u(await sha256(verifier));
  if (!constantTimeEqual(bound, row.challenge)) {
    return jsonResponse({ error: 'code_verifier does not match' }, 400);
  }

  // G4 (L12): the grant lives no longer than the issuing session and the
  // operator's live row; the stored perms are the upper bound. An expired
  // access token would be refreshed (and its roles recomputed) by the reader
  // before any use, so a code bound to it must not mint stale claims.
  const session = await readSession(env, row.session_id_hash);
  if (!session || session.sub !== row.sub || session.expiresAt <= now || session.accessExp <= now) {
    return jsonResponse({ error: 'code is not valid' }, 400);
  }
  const operator = await operatorFor(row.sub, session.perms);
  if (!operator) return jsonResponse({ error: 'code is not valid' }, 400);
  const perms = cliCodePerms(row).filter((perm) => operator.perms.includes(perm));

  let accessToken: string;
  try {
    accessToken = await mintCliBearer(env, { sub: row.sub, perms });
  } catch {
    return textResponse('Bearer keys are not configured', 503);
  }
  return jsonResponse({ access_token: accessToken, token_type: 'Bearer', expires_in: CLI_BEARER_TTL_SECONDS });
}
