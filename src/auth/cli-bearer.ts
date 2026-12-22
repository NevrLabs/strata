/**
 * R2 — the CLI's bearer (design v0.8 §3.3 607, L12 188, K7; D3). The only
 * file that reads `STRATA_BEARER_KEYS`: `kid:key,kid:key`, base64 32-byte
 * keys — the first is current (it signs), both verify. Malformed or unset: the
 * mint refuses (its route answers 503) and every verify refuses.
 *
 * A separate verifier from `verifyBearer` (src/auth/bearer.ts): an IdP agent
 * token is never a CLI bearer, and a CLI bearer is never an IdP token.
 */
import { SignJWT, decodeProtectedHeader, jwtVerify } from 'jose';

import { unb64u } from './cookies';

/** Lane choice (D3): the keys are per installation, so the issuer is a constant. */
export const CLI_BEARER_ISSUER = 'strata:control';
export const CLI_BEARER_AUDIENCE = 'strata-cli';
export const CLI_BEARER_TTL_SECONDS = 3600;

export interface CliBearerEnv {
  STRATA_BEARER_KEYS?: string;
}

export interface CliBearerIdentity {
  sub: string;
  perms: string[];
}

interface BearerKey {
  kid: string;
  key: Uint8Array<ArrayBuffer>;
}

/** `kid:key,kid:key`: the first entry is current, the second the previous one. */
export function bearerKeys(env: CliBearerEnv): BearerKey[] | null {
  const configured = env.STRATA_BEARER_KEYS?.trim();
  if (!configured) return null;
  const entries = configured
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '');
  if (entries.length === 0 || entries.length > 2) return null;
  const keys: BearerKey[] = [];
  for (const entry of entries) {
    const colon = entry.indexOf(':');
    if (colon <= 0) return null;
    const kid = entry.slice(0, colon).trim();
    const raw = entry.slice(colon + 1).trim();
    if (kid === '' || raw === '') return null;
    let key: Uint8Array<ArrayBuffer>;
    try {
      key = unb64u(raw);
    } catch {
      return null;
    }
    if (key.length !== 32) return null;
    if (keys.some((existing) => existing.kid === kid)) return null;
    keys.push({ kid, key });
  }
  return keys;
}

/** L12: the bearer carries the user's permissions at issue; one hour. */
export async function mintCliBearer(
  env: CliBearerEnv,
  input: { sub: string; perms: readonly string[] },
): Promise<string> {
  const keys = bearerKeys(env);
  if (!keys) throw new Error('cli-bearer: STRATA_BEARER_KEYS is not configured (kid:key,kid:key)');
  const current = keys[0];
  const iat = Math.floor(Date.now() / 1000);
  return new SignJWT({ perms: [...input.perms] })
    .setProtectedHeader({ alg: 'HS256', kid: current.kid, typ: 'JWT' })
    .setIssuer(CLI_BEARER_ISSUER)
    .setAudience(CLI_BEARER_AUDIENCE)
    .setSubject(input.sub)
    .setIssuedAt(iat)
    .setExpirationTime(iat + CLI_BEARER_TTL_SECONDS)
    .sign(current.key);
}

/** D3: the key named by `kid` among the two, HS256, issuer, audience `strata-cli`. */
export async function verifyCliBearer(request: Request, env: CliBearerEnv): Promise<CliBearerIdentity> {
  const header = request.headers.get('authorization');
  const match = header ? header.trim().match(/^Bearer\s+(\S+)$/i) : null;
  if (!match) throw new Error('cli-bearer: no bearer token');
  const token = match[1];
  const keys = bearerKeys(env);
  if (!keys) throw new Error('cli-bearer: STRATA_BEARER_KEYS is not configured');
  const { kid } = decodeProtectedHeader(token);
  const key = keys.find((candidate) => candidate.kid === kid);
  if (!key) throw new Error('cli-bearer: unknown kid');
  const { payload } = await jwtVerify(token, key.key, {
    algorithms: ['HS256'],
    issuer: CLI_BEARER_ISSUER,
    audience: CLI_BEARER_AUDIENCE,
    clockTolerance: 30,
  });
  const sub = payload.sub;
  if (typeof sub !== 'string' || sub === '') throw new Error('cli-bearer: no sub');
  const perms = Array.isArray(payload.perms)
    ? payload.perms.filter((value): value is string => typeof value === 'string')
    : [];
  return { sub, perms };
}
