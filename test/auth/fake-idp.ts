import { CompactSign, SignJWT, exportJWK, generateKeyPair, type JWK } from 'jose';
import { vi } from 'vitest';

const encoder = new TextEncoder();

function b64u(value: string): string {
  return btoa(value).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64u(value: string): string {
  return atob(value.replace(/-/g, '+').replace(/_/g, '/'));
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

/**
 * A fake OIDC provider: discovery, JWKS, token and revocation endpoints, and
 * signing helpers for both well-formed and deliberately malformed tokens.
 */
export class FakeIdp {
  static async create(issuer: string, clientId = 'client-1'): Promise<FakeIdp> {
    const idp = new FakeIdp(issuer, clientId);
    const { privateKey, publicKey } = await generateKeyPair('RS256');
    idp.privateKey = privateKey;
    idp.jwk = { ...(await exportJWK(publicKey)), kid: 'key-1', alg: 'RS256', use: 'sig' };
    return idp;
  }

  readonly tokenEndpoint: string;
  readonly jwksUri: string;
  /** ID token claims the token endpoint mints. */
  sub = 'user-1';
  /** When set, the minted ID token carries this nonce (a BFF callback's check). */
  nonce: string | undefined;
  roles: Record<string, Record<string, string>> = {};
  tokenCalls = 0;
  onToken: () => Promise<Response>;

  privateKey!: Awaited<ReturnType<typeof generateKeyPair>>['privateKey'];
  jwk!: JWK;

  private constructor(
    readonly issuer: string,
    readonly clientId: string,
  ) {
    this.tokenEndpoint = `${issuer}/token`;
    this.jwksUri = `${issuer}/keys`;
    this.onToken = async () => json({ access_token: 'access-1', refresh_token: 'refresh-2', expires_in: 300, id_token: await this.mintIdToken() });
  }

  install(): void {
    vi.stubGlobal('fetch', (input: string | URL | Request) => this.handle(input));
  }

  async handle(input: string | URL | Request): Promise<Response> {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url === `${this.issuer}/.well-known/openid-configuration`) {
      return json({
        authorization_endpoint: `${this.issuer}/authorize`,
        token_endpoint: this.tokenEndpoint,
        jwks_uri: this.jwksUri,
        revocation_endpoint: `${this.issuer}/revoke`,
        end_session_endpoint: `${this.issuer}/logout`,
      });
    }
    if (url === this.jwksUri) return json({ keys: [this.jwk] });
    if (url === this.tokenEndpoint) {
      this.tokenCalls += 1;
      return this.onToken();
    }
    if (url === `${this.issuer}/revoke`) return new Response(null, { status: 200 });
    return new Response('not found', { status: 404 });
  }

  async mintIdToken(): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    return new SignJWT({
      iss: this.issuer,
      sub: this.sub,
      aud: this.clientId,
      exp: now + 300,
      iat: now,
      ...(this.nonce === undefined ? {} : { nonce: this.nonce }),
      'urn:zitadel:iam:org:project:roles': this.roles,
    })
      .setProtectedHeader({ alg: 'RS256', kid: 'key-1', typ: 'JWT' })
      .sign(this.privateKey);
  }

  /** Sign the payload text exactly as given (for duplicate members and odd numbers). */
  async signPayload(payload: string, header: Record<string, unknown> = {}): Promise<string> {
    return new CompactSign(encoder.encode(payload))
      .setProtectedHeader({ alg: 'RS256', kid: 'key-1', typ: 'at+jwt', ...header })
      .sign(this.privateKey);
  }

  async sign(claims: Record<string, unknown>, header: Record<string, unknown> = {}): Promise<string> {
    return this.signPayload(JSON.stringify(claims), header);
  }

  static replaceHeader(token: string, header: Record<string, unknown>): string {
    return `${b64u(JSON.stringify(header))}.${token.split('.').slice(1).join('.')}`;
  }

  static decodePayload(token: string): Record<string, unknown> {
    return JSON.parse(fromB64u(token.split('.')[1])) as Record<string, unknown>;
  }
}
