import { decodeProtectedHeader, importJWK, jwtVerify, type JWK, type JWTPayload } from 'jose';

import type { AuthConfig } from './config';

/** The IdP endpoints Strata uses. Discovery is cached per isolate for 10 minutes. */
export interface Discovery {
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  revocation_endpoint?: string;
  end_session_endpoint?: string;
}

export interface Tokens {
  access_token?: string;
  refresh_token?: string;
  id_token?: string;
  expires_in?: number;
  token_type?: string;
}

/** An RFC 6749 error response; `code` is `invalid_grant`, `http_503`, … */
export class OidcError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
  ) {
    super(`oidc: ${code}`);
    this.name = 'OidcError';
  }
}

const TTL_MS = 10 * 60 * 1000;
const discoveryCache = new Map<string, { at: number; value: Discovery }>();
const jwksCache = new Map<string, { at: number; value: JWK[] }>();

async function getJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return (await response.json()) as T;
}

export async function discovery(issuer: string): Promise<Discovery> {
  const hit = discoveryCache.get(issuer);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
  const value = await getJson<Discovery>(`${issuer}/.well-known/openid-configuration`);
  if (!value.authorization_endpoint || !value.token_endpoint || !value.jwks_uri) {
    throw new Error('discovery document is incomplete');
  }
  discoveryCache.set(issuer, { at: Date.now(), value });
  return value;
}

export async function jwks(issuer: string): Promise<JWK[]> {
  const hit = jwksCache.get(issuer);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
  const document = await discovery(issuer);
  const body = await getJson<{ keys?: JWK[] }>(document.jwks_uri);
  const keys = Array.isArray(body.keys) ? body.keys : [];
  jwksCache.set(issuer, { at: Date.now(), value: keys });
  return keys;
}

function basic(clientId: string, clientSecret: string): string {
  return `Basic ${btoa(`${encodeURIComponent(clientId)}:${encodeURIComponent(clientSecret)}`)}`;
}

async function postToken(url: string, cfg: AuthConfig, body: URLSearchParams): Promise<Tokens> {
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      authorization: basic(cfg.clientId, cfg.clientSecret),
    },
    body: body.toString(),
  });
  let body_: Record<string, unknown> = {};
  try {
    body_ = (await response.json()) as Record<string, unknown>;
  } catch {
    // A non-JSON error page still fails below.
  }
  if (!response.ok) {
    throw new OidcError(typeof body_.error === 'string' ? body_.error : `http_${response.status}`, response.status);
  }
  return body_ as Tokens;
}

export async function exchangeCode(
  cfg: AuthConfig,
  input: { code: string; verifier: string; redirectUri: string },
): Promise<Tokens> {
  const document = await discovery(cfg.issuer);
  return postToken(
    document.token_endpoint,
    cfg,
    new URLSearchParams({
      grant_type: 'authorization_code',
      code: input.code,
      redirect_uri: input.redirectUri,
      code_verifier: input.verifier,
    }),
  );
}

export async function refreshTokens(cfg: AuthConfig, refreshToken: string): Promise<Tokens> {
  const document = await discovery(cfg.issuer);
  return postToken(
    document.token_endpoint,
    cfg,
    new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken }),
  );
}

/** RFC 7009. Failures are the caller's to ignore: the session row is already gone. */
export async function revoke(cfg: AuthConfig, token: string): Promise<void> {
  const document = await discovery(cfg.issuer);
  if (!document.revocation_endpoint) return;
  await fetch(document.revocation_endpoint, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      authorization: basic(cfg.clientId, cfg.clientSecret),
    },
    body: new URLSearchParams({ token, token_type_hint: 'refresh_token' }).toString(),
  });
}

export async function verifyIdToken(
  cfg: AuthConfig,
  idToken: string,
  options: { nonce?: string } = {},
): Promise<JWTPayload> {
  const header = decodeProtectedHeader(idToken);
  if (typeof header.alg !== 'string') throw new Error('id token: no alg');
  const keys = await jwks(cfg.issuer);
  const jwk = keys.find((key) => key.kid === header.kid) ?? (keys.length === 1 ? keys[0] : undefined);
  if (!jwk) throw new Error('id token: unknown kid');
  const key = await importJWK(jwk, header.alg);
  const { payload } = await jwtVerify(idToken, key, {
    issuer: cfg.issuer,
    audience: cfg.clientId,
    clockTolerance: 30,
    algorithms: [header.alg],
  });
  if (options.nonce !== undefined && payload.nonce !== options.nonce) throw new Error('id token: nonce mismatch');
  return payload;
}
