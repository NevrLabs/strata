import { importJWK, jwtVerify } from 'jose';

import type { Reader } from '../store/types';
import { agentClearance, mapClearance } from './claims';
import { authConfig, type AuthEnv } from './config';
import { unb64u } from './cookies';
import { ALGORITHMS, findKey } from './oidc';

/**
 * Bearer verification for agents (design §5, K11). Cookie sessions are never
 * consulted here (K7). Every rejection throws; callers that want a 401 catch,
 * and middleware that only builds a Reader falls back to anonymous.
 */

/** RFC 9068 and the `typ` Zitadel and most OIDC providers put on access tokens. */
const TYPES = ['at+jwt', 'JWT'];
const INTEGER_CLAIMS = ['exp', 'nbf', 'iat', 'auth_time'];
const MACHINE_GRANTS = new Set([
  'client_credentials',
  'client-credentials',
  'password',
  'urn:ietf:params:oauth:grant-type:jwt-bearer',
]);

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

const INTEGER_LITERAL = /^-?(?:0|[1-9]\d*)$/;
const DIGIT = /[0-9]/;

/**
 * A JSON parser that keeps the two facts `JSON.parse` throws away: duplicate
 * member names, and whether an integer claim was written as an integer
 * literal (`1.0` and `1e3` are rejected for those claims).
 */
export function parseStrictJson(text: string, integerKeys: readonly string[] = []): Json {
  let at = 0;

  const fail = (message: string): never => {
    throw new Error(`strict JSON: ${message}`);
  };
  const skip = (): void => {
    while (at < text.length && ' \t\n\r'.includes(text[at])) at += 1;
  };

  const string = (): string => {
    at += 1; // opening quote
    let out = '';
    while (at < text.length) {
      const char = text[at];
      at += 1;
      if (char === '"') return out;
      if (char === '\\') {
        const escape = text[at];
        at += 1;
        if (escape === 'u') {
          const hex = text.slice(at, at + 4);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) fail('bad unicode escape');
          out += String.fromCharCode(parseInt(hex, 16));
          at += 4;
        } else if (escape === '"' || escape === '\\' || escape === '/' || escape === 'b' || escape === 'f' || escape === 'n' || escape === 'r' || escape === 't') {
          out += { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' }[escape];
        } else {
          fail('bad escape');
        }
      } else if (char < ' ') {
        fail('control character in string');
      } else {
        out += char;
      }
    }
    return fail('unterminated string');
  };

  const number = (key: string | undefined): number => {
    const start = at;
    if (text[at] === '-') at += 1;
    if (text[at] === '0') at += 1;
    else if (DIGIT.test(text[at] ?? '')) while (DIGIT.test(text[at] ?? '')) at += 1;
    else fail('bad number');
    if (text[at] === '.') {
      at += 1;
      if (!DIGIT.test(text[at] ?? '')) fail('bad number');
      while (DIGIT.test(text[at] ?? '')) at += 1;
    }
    if (text[at] === 'e' || text[at] === 'E') {
      at += 1;
      if (text[at] === '+' || text[at] === '-') at += 1;
      if (!DIGIT.test(text[at] ?? '')) fail('bad number');
      while (DIGIT.test(text[at] ?? '')) at += 1;
    }
    const literal = text.slice(start, at);
    const value = Number(literal);
    if (!Number.isFinite(value)) fail('bad number');
    if (key !== undefined && integerKeys.includes(key)) {
      if (!INTEGER_LITERAL.test(literal)) fail(`non-integer literal for ${key}`);
      if (!Number.isSafeInteger(value)) fail(`unsafe integer for ${key}`);
    }
    return value;
  };

  const value = (key?: string): Json => {
    skip();
    const char = text[at];
    if (char === '{') return object();
    if (char === '[') return array();
    if (char === '"') return string();
    if (char === '-' || DIGIT.test(char ?? '')) return number(key);
    if (text.startsWith('true', at)) {
      at += 4;
      return true;
    }
    if (text.startsWith('false', at)) {
      at += 5;
      return false;
    }
    if (text.startsWith('null', at)) {
      at += 4;
      return null;
    }
    return fail(`unexpected ${char ?? 'end of input'}`);
  };

  const object = (): { [key: string]: Json } => {
    at += 1;
    const out: { [key: string]: Json } = Object.create(null) as { [key: string]: Json };
    skip();
    if (text[at] === '}') {
      at += 1;
      return out;
    }
    for (;;) {
      skip();
      if (text[at] !== '"') fail('expected member name');
      const key = string();
      skip();
      if (text[at] !== ':') fail('expected :');
      at += 1;
      const member = value(key);
      if (Object.prototype.hasOwnProperty.call(out, key)) fail(`duplicate member ${key}`);
      out[key] = member;
      skip();
      if (text[at] === ',') {
        at += 1;
        continue;
      }
      if (text[at] === '}') {
        at += 1;
        return out;
      }
      return fail('expected , or }');
    }
  };

  const array = (): Json[] => {
    at += 1;
    const out: Json[] = [];
    skip();
    if (text[at] === ']') {
      at += 1;
      return out;
    }
    for (;;) {
      out.push(value());
      skip();
      if (text[at] === ',') {
        at += 1;
        continue;
      }
      if (text[at] === ']') {
        at += 1;
        return out;
      }
      return fail('expected , or ]');
    }
  };

  const parsed = value();
  skip();
  if (at !== text.length) fail('trailing data');
  return parsed;
}

function isObject(value: Json): value is { [key: string]: Json } {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function segment(token: string, index: number): Json {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(unb64u(token.split('.')[index]));
  return parseStrictJson(text, index === 1 ? INTEGER_CLAIMS : []);
}

function bearer(request: Request): string {
  const header = request.headers.get('authorization') ?? '';
  const match = header.trim().match(/^Bearer (.+)$/i);
  if (!match) throw new Error('bearer: missing token');
  return match[1];
}

function audience(value: Json | undefined): readonly string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value) && value.every((item) => typeof item === 'string')) return value;
  throw new Error('bearer: bad aud');
}

function integerClaim(payload: { [key: string]: Json }, name: string, required: boolean): number | undefined {
  const value = payload[name];
  if (value === undefined && !required) return undefined;
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) throw new Error(`bearer: bad ${name}`);
  return value;
}

export async function verifyBearer(request: Request, env: AuthEnv): Promise<Reader> {
  const cfg = authConfig(env);
  if (!cfg) throw new Error('bearer: not configured');

  const token = bearer(request);
  if (token.split('.').length !== 3) throw new Error('bearer: not a JWT');
  const rawHeader = segment(token, 0);
  const rawPayload = segment(token, 1);
  if (!isObject(rawHeader) || !isObject(rawPayload)) throw new Error('bearer: not a JWT');

  if (typeof rawHeader.typ !== 'string' || !TYPES.includes(rawHeader.typ)) throw new Error('bearer: bad typ');
  const alg = rawHeader.alg;
  if (typeof alg !== 'string' || !ALGORITHMS.includes(alg)) throw new Error('bearer: alg not allowed');
  if (typeof rawHeader.kid !== 'string') throw new Error('bearer: unknown kid');

  if (rawPayload.iss !== cfg.issuer) throw new Error('bearer: wrong iss');
  // Agents are access tokens from an allowlisted agent client (design §5). The
  // wiki's own client never qualifies, so a leaked ID token is not a bearer,
  // and a machine (client_credentials) token from any other client is refused
  // even on IdPs that send no `gty`.
  if (cfg.agentClientIds.length === 0 || !cfg.agentAudience) throw new Error('bearer: agents not configured');
  if (!audience(rawPayload.aud).includes(cfg.agentAudience)) throw new Error('bearer: aud miss');
  const client = rawPayload.client_id ?? rawPayload.azp;
  if (typeof client !== 'string' || !cfg.agentClientIds.includes(client)) throw new Error('bearer: client not allowed');
  for (const claim of ['nonce', 'at_hash', 'c_hash']) {
    if (claim in rawPayload) throw new Error('bearer: id token');
  }
  const sub = rawPayload.sub;
  if (typeof sub !== 'string' || sub === '') throw new Error('bearer: bad sub');
  integerClaim(rawPayload, 'exp', true);
  integerClaim(rawPayload, 'nbf', false);
  integerClaim(rawPayload, 'iat', false);

  // Delegated, proof-of-possession and critical-extension tokens are out of scope.
  for (const claim of ['act', 'cnf', 'nv_crit']) {
    if (claim in rawPayload) throw new Error(`bearer: ${claim} present`);
  }
  // A client_credentials token is a machine, not a user with a clearance.
  if ('gty' in rawPayload) {
    if (typeof rawPayload.gty !== 'string' || MACHINE_GRANTS.has(rawPayload.gty)) throw new Error('bearer: machine token');
  }

  const jwk = await findKey(cfg.issuer, rawHeader.kid);
  if (!jwk) throw new Error('bearer: unknown kid');
  if (jwk.alg !== alg) throw new Error('bearer: alg does not match the JWK');

  const key = await importJWK(jwk, alg);
  await jwtVerify(token, key, {
    issuer: cfg.issuer,
    audience: cfg.agentAudience,
    clockTolerance: 30,
    algorithms: [alg],
  });

  const { clearance, perms } = mapClearance(rawPayload, cfg.mapping);
  return {
    kind: 'agent',
    sub,
    clearance: agentClearance(clearance, cfg.mapping),
    perms,
  };
}
