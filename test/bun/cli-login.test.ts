/**
 * B3/L12: the CLI's loopback OIDC flow with PKCE against a stub control plane:
 * a 0600 token file, a one-time code bound to the challenge, spent on a wrong
 * verifier or a replay, https except loopback, refused redirects, and a
 * listener that answers only the first GET /callback.
 */
import { describe, expect, it } from 'bun:test';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { login, openBrowser } from '../../cli/login';

interface StubCode {
  challenge: string;
  used: boolean;
}

interface StubState {
  codes: Map<string, StubCode>;
  lastCode: string;
  lastChallenge: string;
  logins: number;
  // When set, /login ignores the received challenge and binds this one.
  bindChallenge: string | null;
  // When set, the token exchange answers a redirect instead of a token.
  redirectToken: boolean;
}

function startStub(): {
  url: string;
  state: StubState;
  stop: () => Promise<void>;
  exchange: (code: string, verifier: string) => Promise<Response>;
} {
  const state: StubState = {
    codes: new Map(),
    lastCode: '',
    lastChallenge: '',
    logins: 0,
    bindChallenge: null,
    redirectToken: false,
  };
  const TOKEN = 'stub-bearer-token-0123456789';
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (request.method === 'GET' && url.pathname === '/_strata/c/login') {
        const challenge = url.searchParams.get('code_challenge') ?? '';
        const redirect = url.searchParams.get('redirect_uri') ?? '';
        const code = randomBytes(16).toString('hex');
        const bound = state.bindChallenge ?? challenge;
        state.bindChallenge = null;
        state.codes.set(code, { challenge: bound, used: false });
        state.lastCode = code;
        state.lastChallenge = bound;
        state.logins += 1;
        return new Response(null, { status: 302, headers: { location: `${redirect}?code=${code}` } });
      }
      if (request.method === 'POST' && url.pathname === '/_strata/c/cli/token') {
        if (state.redirectToken) {
          return new Response(null, { status: 302, headers: { location: 'http://example.invalid/token' } });
        }
        let body: { code?: unknown; code_verifier?: unknown } = {};
        try {
          body = (await request.json()) as { code?: unknown; code_verifier?: unknown };
        } catch {
          return Response.json({ error: 'invalid_request' }, { status: 400 });
        }
        if (typeof body.code !== 'string' || typeof body.code_verifier !== 'string') {
          return Response.json({ error: 'invalid_request' }, { status: 400 });
        }
        const entry = state.codes.get(body.code);
        if (!entry || entry.used) return Response.json({ error: 'invalid_grant' }, { status: 400 });
        const challenge = createHash('sha256').update(body.code_verifier).digest('base64url');
        if (challenge !== entry.challenge) {
          entry.used = true;
          return Response.json({ error: 'invalid_grant' }, { status: 400 });
        }
        entry.used = true;
        return Response.json({ access_token: TOKEN, token_type: 'Bearer', expires_in: 3600 });
      }
      return new Response('not found', { status: 404 });
    },
  });
  return {
    url: `http://127.0.0.1:${server.port}`,
    state,
    stop: async () => {
      await server.stop(true);
    },
    exchange: (code, verifier) =>
      fetch(`http://127.0.0.1:${server.port}/_strata/c/cli/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code, code_verifier: verifier }),
      }),
  };
}

describe('B3/L12 CLI login', () => {
  it('stores the bearer 0600 via the first loopback GET /callback and answers only /callback', async () => {
    const stub = startStub();
    const configHome = mkdtempSync(join(tmpdir(), 'strata-cli-login-'));
    const previous = process.env.XDG_CONFIG_HOME;
    process.env.XDG_CONFIG_HOME = configHome;
    const printed: string[] = [];
    const previousLog = console.log;
    const previousError = console.error;
    console.log = (...args: unknown[]) => printed.push(args.map(String).join(' '));
    console.error = (...args: unknown[]) => printed.push(args.map(String).join(' '));
    const verifier = randomBytes(32).toString('base64url');
    let redirectOrigin = '';
    try {
      const result = await login({
        controlPlane: stub.url,
        codeVerifier: verifier,
        openUrl: async (url) => {
          const parsed = new URL(url);
          const expectedChallenge = createHash('sha256').update(verifier).digest('base64url');
          if (parsed.searchParams.get('code_challenge') !== expectedChallenge) {
            throw new Error('login URL lacks the PKCE challenge');
          }
          const redirect = new URL(parsed.searchParams.get('redirect_uri') ?? '');
          redirectOrigin = redirect.origin;
          if (redirect.protocol !== 'http:' || redirect.hostname !== '127.0.0.1' || redirect.pathname !== '/callback') {
            throw new Error(`unexpected loopback redirect: ${redirect.href}`);
          }
          const other = await fetch(`${redirect.origin}/not-callback`);
          expect(other.status).toBe(404);
          const response = await fetch(url);
          expect(response.status).toBe(200);
          const body = await response.text();
          expect(body.includes('You may close this window')).toBe(true);
          // F6: other methods get 405, and a second GET changes nothing.
          const post = await fetch(`${redirect.origin}/callback`, { method: 'POST' });
          expect(post.status).toBe(405);
          const second = await fetch(`${redirect.origin}/callback?code=other`);
          expect(second.status).toBe(410);
        },
      });
      expect(result.control_plane).toBe(stub.url);
      expect(stub.state.logins).toBe(1);
      const config = JSON.parse(readFileSync(result.config_path, 'utf8')) as Record<string, unknown>;
      expect(config.control_plane).toBe(stub.url);
      expect(config.access_token).toBe('stub-bearer-token-0123456789');
      expect(config.token_type).toBe('Bearer');
      expect(config.expires_in).toBe(3600);
      expect(statSync(result.config_path).mode & 0o777).toBe(0o600);
      expect(statSync(join(configHome, 'strata')).mode & 0o777).toBe(0o700);
      // The token is never printed.
      expect(printed.join('\n').includes('stub-bearer-token-0123456789')).toBe(false);
      // A replayed code is refused.
      const replay = await stub.exchange(stub.state.lastCode, verifier);
      expect(replay.status).toBe(400);
      // The loopback listener is closed after the login.
      let closed = false;
      try {
        await fetch(`${redirectOrigin}/callback?code=late`);
      } catch {
        closed = true;
      }
      expect(closed).toBe(true);
    } finally {
      console.log = previousLog;
      console.error = previousError;
      if (previous === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = previous;
      await stub.stop();
      rmSync(configHome, { recursive: true, force: true });
    }
  });

  it('refuses a wrong code_verifier and spends the code for the right verifier afterwards', async () => {
    const stub = startStub();
    const configHome = mkdtempSync(join(tmpdir(), 'strata-cli-login-wrong-'));
    const previous = process.env.XDG_CONFIG_HOME;
    process.env.XDG_CONFIG_HOME = configHome;
    const verifier = randomBytes(32).toString('base64url');
    const rightVerifier = randomBytes(32).toString('base64url');
    stub.state.bindChallenge = createHash('sha256').update(rightVerifier).digest('base64url');
    try {
      let message = '';
      try {
        await login({
          controlPlane: stub.url,
          codeVerifier: verifier,
          openUrl: async (url) => {
            const response = await fetch(url);
            expect(response.status).toBe(200);
          },
        });
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }
      expect(message).toMatch(/refused the token exchange \(HTTP 400\)/);
      // The wrong verifier spent the code: the right one is now refused too.
      const retry = await stub.exchange(stub.state.lastCode, rightVerifier);
      expect(retry.status).toBe(400);
      // Nothing was stored.
      let missing = false;
      try {
        statSync(join(configHome, 'strata', 'cli.json'));
      } catch {
        missing = true;
      }
      expect(missing).toBe(true);
    } finally {
      if (previous === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = previous;
      await stub.stop();
      rmSync(configHome, { recursive: true, force: true });
    }
  });

  it('fails when the first callback carries no code (not retriable)', async () => {
    const stub = startStub();
    const configHome = mkdtempSync(join(tmpdir(), 'strata-cli-login-nocode-'));
    const previous = process.env.XDG_CONFIG_HOME;
    process.env.XDG_CONFIG_HOME = configHome;
    try {
      const started = Date.now();
      let message = '';
      try {
        await login({
          controlPlane: stub.url,
          timeoutMs: 5000,
          openUrl: async (url) => {
            const parsed = new URL(url);
            const redirect = parsed.searchParams.get('redirect_uri') ?? '';
            const response = await fetch(redirect);
            expect(response.status).toBe(400);
          },
        });
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }
      expect(message).toMatch(/callback carried no code/);
      expect(Date.now() - started).toBeLessThan(2000);
    } finally {
      if (previous === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = previous;
      await stub.stop();
      rmSync(configHome, { recursive: true, force: true });
    }
  });

  it('refuses a redirecting token exchange and stores nothing', async () => {
    const stub = startStub();
    stub.state.redirectToken = true;
    const configHome = mkdtempSync(join(tmpdir(), 'strata-cli-login-redirect-'));
    const previous = process.env.XDG_CONFIG_HOME;
    process.env.XDG_CONFIG_HOME = configHome;
    try {
      let message = '';
      try {
        await login({
          controlPlane: stub.url,
          openUrl: async (url) => {
            const response = await fetch(url);
            expect(response.status).toBe(200);
          },
        });
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }
      expect(message).toMatch(/token exchange failed/);
      expect(message).toMatch(/redirects are refused/);
      let missing = false;
      try {
        statSync(join(configHome, 'strata', 'cli.json'));
      } catch {
        missing = true;
      }
      expect(missing).toBe(true);
    } finally {
      if (previous === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = previous;
      await stub.stop();
      rmSync(configHome, { recursive: true, force: true });
    }
  });

  it('refuses plain http off loopback and never echoes the configured URL', async () => {
    for (const bad of ['http://example.com:4321/api', 'ftp://127.0.0.1:9999', 'not a url secret-token-xyz']) {
      let message = '';
      try {
        await login({ controlPlane: bad, timeoutMs: 200 });
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }
      expect(message).toMatch(/control plane URL/);
      expect(message.includes('example.com')).toBe(false);
      expect(message.includes('secret-token-xyz')).toBe(false);
      expect(message.includes('9999')).toBe(false);
    }
  });

  it('prints the URL and completes when no opener exists', async () => {
    const stub = startStub();
    const configHome = mkdtempSync(join(tmpdir(), 'strata-cli-login-noopener-'));
    const emptyPath = mkdtempSync(join(tmpdir(), 'strata-cli-login-nopath-'));
    const previousConfig = process.env.XDG_CONFIG_HOME;
    const previousPath = process.env.PATH;
    process.env.XDG_CONFIG_HOME = configHome;
    process.env.PATH = emptyPath;
    const printed: string[] = [];
    const previousError = console.error;
    console.error = (...args: unknown[]) => printed.push(args.map(String).join(' '));
    try {
      const result = await login({
        controlPlane: stub.url,
        openUrl: async (url) => {
          expect(openBrowser(url)).toBe(false);
          const response = await fetch(url);
          expect(response.status).toBe(200);
        },
      });
      const config = JSON.parse(readFileSync(result.config_path, 'utf8')) as Record<string, unknown>;
      expect(config.access_token).toBe('stub-bearer-token-0123456789');
      expect(printed.join('\n')).toContain('open this URL to sign in:');
      expect(printed.join('\n')).toContain('/_strata/c/login');
    } finally {
      console.error = previousError;
      process.env.PATH = previousPath;
      if (previousConfig === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = previousConfig;
      await stub.stop();
      rmSync(configHome, { recursive: true, force: true });
      rmSync(emptyPath, { recursive: true, force: true });
    }
  });

  it('fails with a one-line reason at the deadline when no callback arrives', async () => {
    const configHome = mkdtempSync(join(tmpdir(), 'strata-cli-login-timeout-'));
    const previous = process.env.XDG_CONFIG_HOME;
    process.env.XDG_CONFIG_HOME = configHome;
    try {
      let message = '';
      try {
        await login({
          controlPlane: 'http://127.0.0.1:1',
          timeoutMs: 120,
          openUrl: async () => {
            // The browser never reaches the loopback callback.
          },
        });
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }
      expect(message).toMatch(/timed out after 120 ms/);
    } finally {
      if (previous === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = previous;
      rmSync(configHome, { recursive: true, force: true });
    }
  });
});
