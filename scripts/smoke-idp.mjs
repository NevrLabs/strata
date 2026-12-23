#!/usr/bin/env node
// The smoke's issuer (#79): a loopback fake OIDC IdP serving the one document the login
// route fetches before it redirects — discovery. The smoke never follows the redirect
// (no token is minted, no session is signed): it proves the route starts PKCE toward the
// configured issuer, so the fake needs no keys. Without it the smoke was red whenever the
// live issuer was unreachable — a reason outside the repository, not a gate on the code.
import { createServer } from 'node:http';

const port = Number(process.argv[2] ?? 4603);
const issuer = `http://127.0.0.1:${port}`;
const document = JSON.stringify({
  issuer,
  authorization_endpoint: `${issuer}/authorize`,
  // PROBE (#79, not for merge): no token_endpoint — the document is incomplete, the login
  // route answers 503, and the smoke's login probe goes red exactly where the live-IdP outage did.
  jwks_uri: `${issuer}/jwks`,
  response_types_supported: ['code'],
  subject_types_supported: ['public'],
  id_token_signing_alg_values_supported: ['ES256'],
  scopes_supported: ['openid'],
  token_endpoint_auth_methods_supported: ['none'],
  code_challenge_methods_supported: ['S256'],
});
let hits = 0;
createServer((req, res) => {
  if (req.url === '/__stats') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ hits }));
    return;
  }
  hits += 1;
  if (req.url === '/.well-known/openid-configuration') {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(document);
    return;
  }
  res.writeHead(404, { 'content-type': 'text/plain' });
  res.end('not found');
}).listen(port, '127.0.0.1', () => console.log(`smoke-idp: ${issuer}`));
