/**
 * R2 (G6): the smallest HTTP OIDC provider for the control plane's Bun probes.
 * Discovery, JWKS, a token endpoint that signs a test id_token (or returns a
 * garbage one for `code=idp-garbage`) and a request counter the shell probes
 * read at `/__stats`. Throwaway test key only — never a real credential.
 */
import { SignJWT, exportJWK, generateKeyPair } from 'jose';

const port = Number(process.env.IDP_PORT ?? 4603);
const clientId = process.env.IDP_CLIENT_ID ?? 'r2-client';
const issuer = `http://127.0.0.1:${port}`;
const { privateKey, publicKey } = await generateKeyPair('RS256');
const jwk = { ...(await exportJWK(publicKey)), kid: 'key-1', alg: 'RS256', use: 'sig' };
let discoveryCalls = 0;
let tokenCalls = 0;
/** The one valid token code carries the callback's nonce; the other is garbage. */
const VALID_CODE_PREFIX = 'nonce:';
const GARBAGE_CODE = 'idp-garbage';

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

async function idToken(sub: string, nonce: string | undefined): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({
    iss: issuer,
    sub,
    aud: clientId,
    exp: now + 300,
    iat: now,
    ...(nonce === undefined ? {} : { nonce }),
    'urn:zitadel:iam:org:project:roles': { 'strata:site:create': { 'org-1': 'example.com' } },
  })
    .setProtectedHeader({ alg: 'RS256', kid: 'key-1', typ: 'JWT' })
    .sign(privateKey);
}

Bun.serve({
  hostname: '127.0.0.1',
  port,
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/.well-known/openid-configuration') {
      discoveryCalls += 1;
      return json({
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/jwks`,
        revocation_endpoint: `${issuer}/revoke`,
        end_session_endpoint: `${issuer}/logout`,
      });
    }
    if (url.pathname === '/jwks') return json({ keys: [jwk] });
    if (url.pathname === '/__stats') return json({ discovery: discoveryCalls, token: tokenCalls });
    if (url.pathname === '/token' && request.method === 'POST') {
      tokenCalls += 1;
      const form = new URLSearchParams(await request.text());
      const code = form.get('code') ?? '';
      if (code === GARBAGE_CODE) {
        return json({ access_token: 'access-1', refresh_token: 'refresh-1', expires_in: 300, id_token: 'not-a-jwt' });
      }
      // One valid code names the callback's nonce (`nonce:<nonce>`): the
      // signed id_token must carry it for the callback's nonce check.
      if (!code.startsWith(VALID_CODE_PREFIX)) return json({ error: 'invalid_grant' }, 400);
      const nonce = code.slice(VALID_CODE_PREFIX.length);
      return json({
        access_token: 'access-1',
        refresh_token: 'refresh-1',
        expires_in: 300,
        id_token: await idToken('op-seed-1', nonce),
      });
    }
    if (url.pathname === '/revoke' || url.pathname === '/logout') return new Response(null, { status: 200 });
    return new Response('not found', { status: 404 });
  },
});

console.log(`control-idp listening on ${issuer}`);
