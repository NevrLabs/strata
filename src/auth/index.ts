import { anonymousReader, type Reader } from '../store/types';
import { verifyBearer } from './bearer';
import { mapClearance } from './claims';
import { authConfig, type AuthEnv } from './config';
import { SESSION_COOKIE, readCookie, seal, sha256Hex, unseal } from './cookies';
import { OidcError, refreshTokens, verifyIdToken } from './oidc';
import {
  claimRefreshLock,
  deleteSession,
  readSession,
  releaseRefreshLock,
  saveRefreshedSession,
  SESSION_IDLE_SECONDS,
  SESSION_MAX_SECONDS,
  type SessionRow,
} from './sessions';

export { authConfig, type AuthConfig, type AuthEnv } from './config';
export { agentClearance, mapClearance, zitadel } from './claims';
export { verifyBearer } from './bearer';
export { isSameOrigin, safeNext } from './http';

export const REFRESH_LOCK_SECONDS = 30;
const ACCESS_FALLBACK_SECONDS = 300;

/** Tokens at rest are sealed with the same key as the cookies. */
interface RefreshBlob {
  refresh_token: string;
  /** Sign-in + 90 days, the hard cap the idle window may not extend past. */
  deadline: number;
}

export function readerFromSession(session: SessionRow): Reader {
  return { kind: 'user', sub: session.sub, name: session.name, clearance: session.clearance, perms: session.perms };
}

const inflight = new Map<string, Promise<SessionRow | null>>();

/** One refresh per session per isolate; D1's `refresh_lock_until` covers isolates. */
function singleFlight(idHash: string, run: () => Promise<SessionRow | null>): Promise<SessionRow | null> {
  const running = inflight.get(idHash);
  if (running) return running;
  const promise = run().finally(() => {
    inflight.delete(idHash);
  });
  inflight.set(idHash, promise);
  return promise;
}

function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

/**
 * Refresh once, recompute clearance from the new ID token (this is how
 * revocations land, within one access-token lifetime), and keep the session
 * row's hard cap.
 */
async function refreshSession(env: AuthEnv, idHash: string, now: number, force = false): Promise<SessionRow | null> {
  const cfg = authConfig(env);
  if (!cfg) return null;

  const seen = await readSession(env, idHash);
  if (!seen) return null;

  if (!(await claimRefreshLock(env, idHash, now, now + REFRESH_LOCK_SECONDS))) {
    // Another isolate holds the lock. Wait for its write; fail closed after 2 s.
    for (let attempt = 0; attempt < 20; attempt += 1) {
      await sleep(100);
      const latest = await readSession(env, idHash);
      if (!latest) return null;
      // A forced refresh must see the holder's write, not just a live token:
      // the row is rewritten (and the lock cleared) in one statement, so a
      // changed `refreshEnc` is the finished refresh. Otherwise fail closed.
      if (force ? latest.refreshEnc !== seen.refreshEnc : latest.accessExp > now) return latest;
    }
    return null;
  }

  // Re-read under the lock: another isolate may have rotated the refresh token
  // between our first read and the lock, and refresh-token reuse detection
  // would revoke the whole family if we sent the old one.
  const locked = await readSession(env, idHash);
  if (!locked) return null;
  if (!force && locked.accessExp > now) {
    await releaseRefreshLock(env, idHash);
    return locked;
  }
  const session = locked;

  const blob = session.refreshEnc ? await unseal<RefreshBlob>(cfg.sessionSecret, session.refreshEnc) : null;
  if (!blob?.refresh_token) {
    await deleteSession(env, idHash);
    return null;
  }

  let tokens;
  try {
    tokens = await refreshTokens(cfg, blob.refresh_token);
  } catch (error) {
    if (error instanceof OidcError && error.code === 'invalid_grant') {
      // Re-read first: another isolate may have rotated the token already.
      const latest = await readSession(env, idHash);
      if (latest && latest.refreshEnc !== session.refreshEnc) return latest;
      await deleteSession(env, idHash);
      return null;
    }
    // IdP unreachable (§9): keep the session, let the next request retry.
    await releaseRefreshLock(env, idHash);
    return null;
  }

  if (!tokens.id_token) {
    await releaseRefreshLock(env, idHash);
    return null;
  }

  let claims;
  try {
    claims = await verifyIdToken(cfg, tokens.id_token, { sub: session.sub });
  } catch {
    await releaseRefreshLock(env, idHash);
    return null;
  }

  const { clearance, perms } = mapClearance(claims, cfg.mapping);
  const accessExp = now + (typeof tokens.expires_in === 'number' ? tokens.expires_in : ACCESS_FALLBACK_SECONDS);
  const deadline = typeof blob.deadline === 'number' ? blob.deadline : now + SESSION_MAX_SECONDS;
  const refreshEnc = await seal(cfg.sessionSecret, {
    refresh_token: tokens.refresh_token ?? blob.refresh_token,
    deadline,
  } satisfies RefreshBlob);
  const idTokenEnc = await seal(cfg.sessionSecret, tokens.id_token);
  const expiresAt = Math.min(now + SESSION_IDLE_SECONDS, deadline);

  await saveRefreshedSession(env, idHash, { clearance, perms, refreshEnc, idTokenEnc, accessExp, expiresAt });
  return { ...session, clearance, perms, refreshEnc, idTokenEnc, accessExp, expiresAt };
}

/**
 * K7/F1: a bearer is verified only for the JSON API. Every other route builds
 * its reader from the cookie alone and ignores `Authorization`, so an agent
 * token can read but never inherit a user's `page:*` perms on the editor.
 */
export const bearerScope = (request: Request): boolean => new URL(request.url).pathname.startsWith('/_strata/api/');

/**
 * The one Reader builder (design §2). A bearer token is verified on its own and
 * never falls back to a cookie (K7), but only inside the bearer API's scope. A
 * bad bearer does not throw here: routes that require an agent call
 * `verifyBearer` directly and answer 401.
 */
export async function resolveReader(request: Request, env: AuthEnv, ctx: ExecutionContext): Promise<Reader> {
  void ctx;

  if (bearerScope(request) && request.headers.has('authorization')) {
    try {
      return await verifyBearer(request, env);
    } catch {
      return anonymousReader;
    }
  }

  const cfg = authConfig(env);
  if (!cfg) return anonymousReader;

  const cookie = readCookie(request, SESSION_COOKIE);
  if (!cookie) return anonymousReader;

  const now = Math.floor(Date.now() / 1000);
  const idHash = await sha256Hex(cookie);
  let session = await readSession(env, idHash);
  if (!session) return anonymousReader;

  if (session.expiresAt <= now) {
    await deleteSession(env, idHash);
    return anonymousReader;
  }

  if (session.accessExp <= now) {
    session = await singleFlight(idHash, () => refreshSession(env, idHash, now));
  }

  return session ? readerFromSession(session) : anonymousReader;
}

/**
 * §6: before a level is lowered, the reader is re-checked against the IdP. A
 * forced refresh recomputes clearance and perms from a fresh ID token, so a
 * revocation lands now rather than within one access-token lifetime. Anything
 * short of a verified refresh is anonymous: the caller then refuses the write.
 */
export async function refreshNow(request: Request, env: AuthEnv): Promise<Reader> {
  const cfg = authConfig(env);
  if (!cfg) return anonymousReader;

  const cookie = readCookie(request, SESSION_COOKIE);
  if (!cookie) return anonymousReader;

  const now = Math.floor(Date.now() / 1000);
  const idHash = await sha256Hex(cookie);
  const session = await readSession(env, idHash);
  if (!session || session.expiresAt <= now) return anonymousReader;

  const refreshed = await singleFlight(idHash, () => refreshSession(env, idHash, now, true));
  return refreshed ? readerFromSession(refreshed) : anonymousReader;
}
