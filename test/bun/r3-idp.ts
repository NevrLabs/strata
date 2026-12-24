/**
 * R3 — the smallest HTTP OIDC provider for the Bun two-site rehearsal: discovery,
 * JWKS and an agent-token mint endpoint (`/mint-agent?aud=…&client_id=…&sub=…`)
 * signed with a throwaway RS256 key (never a real credential). The site bearer
 * verifier reads discovery + JWKS exactly as in production.
 */
import { SignJWT, exportJWK, generateKeyPair } from 'jose';

const port = Number(process.env.R3_IDP_PORT ?? 4605);
const issuer = `http://127.0.0.1:${port}`;
const { privateKey, publicKey } = await generateKeyPair('RS256');
const jwk = { ...(await exportJWK(publicKey)), kid: 'r3-key', alg: 'RS256', use: 'sig' };

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

Bun.serve({
  hostname: '127.0.0.1',
  port,
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/.well-known/openid-configuration') {
      return json({
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/jwks`,
        revocation_endpoint: `${issuer}/revoke`,
        end_session_endpoint: `${issuer}/logout`,
      });
    }
    if (url.pathname === '/jwks') return json({ keys: [jwk] });
    if (url.pathname === '/mint-agent') {
      const aud = url.searchParams.get('aud') ?? '';
      const clientId = url.searchParams.get('client_id') ?? '';
      const sub = url.searchParams.get('sub') ?? 'agent-user';
      if (!aud || !clientId) return json({ error: 'aud and client_id are required' }, 400);
      const now = Math.floor(Date.now() / 1000);
      const token = await new SignJWT({
        iss: issuer,
        sub,
        aud,
        client_id: clientId,
        iat: now,
        exp: now + 300,
        'urn:zitadel:iam:org:project:roles': {
          'strata:clearance:restricted': { 'org-1': 'example' },
        },
      })
        .setProtectedHeader({ alg: 'RS256', kid: 'r3-key', typ: 'JWT' })
        .sign(privateKey);
      return json({ token });
    }
    if (url.pathname === '/token' || url.pathname === '/revoke' || url.pathname === '/logout') {
      return json({ error: 'not_used' }, 400);
    }
    return new Response('not found', { status: 404 });
  },
});

console.log(`r3-idp listening on ${issuer}`);
