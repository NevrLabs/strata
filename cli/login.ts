/**
 * `strata login` — L12's loopback OIDC flow with PKCE (design v0.8 §0.3 L12,
 * §7.1): a one-time loopback listener takes the control plane's one-time code
 * bound to the SHA-256 challenge, the CLI exchanges it at
 * `POST /_strata/c/cli/token` with its verifier, and the bearer (never
 * printed) is stored 0600 beside the control plane URL.
 */
import { constants, accessSync, chmodSync, closeSync, mkdirSync, openSync, renameSync, unlinkSync, writeSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { join, dirname } from 'node:path';

export const LOGIN_TIMEOUT_MS = 60_000;
export const TOKEN_EXCHANGE_TIMEOUT_MS = 15_000;

export interface LoginOptions {
  controlPlane?: string | undefined;
  openUrl?: ((url: string) => void | Promise<void>) | undefined;
  codeVerifier?: string | undefined;
  timeoutMs?: number | undefined;
}

export interface LoginResult {
  config_path: string;
  control_plane: string;
}

interface StoredToken {
  control_plane: string;
  access_token: string;
  token_type: string;
  expires_in: number;
}

function executable(name: string): boolean {
  const path = process.env.PATH ?? '';
  for (const dir of path.split(':')) {
    if (dir === '') continue;
    try {
      accessSync(join(dir, name), constants.X_OK);
      return true;
    } catch {
      // Keep looking.
    }
  }
  return false;
}

/**
 * F6: open the browser through `open` (darwin) or `xdg-open` (linux) with a
 * fixed argv — never a shell. When no opener exists the public URL is printed.
 */
export function openBrowser(url: string): boolean {
  const opener = process.platform === 'darwin' ? 'open' : process.platform === 'linux' ? 'xdg-open' : null;
  if (opener !== null && executable(opener)) {
    try {
      const proc = Bun.spawn([opener, url], { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' });
      proc.unref();
      return true;
    } catch {
      // Fall through to printing the URL.
    }
  }
  console.error(`open this URL to sign in: ${url}`);
  return false;
}

function configPath(): string {
  const base =
    process.env.XDG_CONFIG_HOME && process.env.XDG_CONFIG_HOME !== ''
      ? process.env.XDG_CONFIG_HOME
      : process.env.HOME && process.env.HOME !== ''
        ? join(process.env.HOME, '.config')
        : '';
  if (base === '') throw new Error('cannot locate the CLI config directory (set HOME or XDG_CONFIG_HOME)');
  return join(base, 'strata', 'cli.json');
}

function storeToken(path: string, config: StoredToken): void {
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const temp = join(dir, `.cli.${randomBytes(8).toString('hex')}.tmp`);
  let fd: number | null = null;
  try {
    fd = openSync(temp, 'wx', 0o600);
    writeSync(fd, `${JSON.stringify(config, null, 2)}\n`);
    closeSync(fd);
    fd = null;
    chmodSync(temp, 0o600);
    renameSync(temp, path);
  } catch (error) {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // Already closed by the write error path.
      }
    }
    try {
      unlinkSync(temp);
    } catch {
      // The temp file was never created or was renamed.
    }
    throw error;
  }
}

function parseToken(body: unknown): { access_token: string; token_type: string; expires_in: number } {
  if (typeof body !== 'object' || body === null) throw new Error('the control plane returned no token');
  const record = body as { access_token?: unknown; token_type?: unknown; expires_in?: unknown };
  if (typeof record.access_token !== 'string' || record.access_token === '') {
    throw new Error('the control plane returned no access_token');
  }
  if (typeof record.token_type !== 'string' || record.token_type.toLowerCase() !== 'bearer') {
    throw new Error('the control plane returned an unsupported token_type');
  }
  const expiresIn = typeof record.expires_in === 'number' && Number.isFinite(record.expires_in) ? record.expires_in : 0;
  return { access_token: record.access_token, token_type: 'Bearer', expires_in: expiresIn };
}

/** F6: https everywhere except loopback; the refusal never echoes the configured value. */
function parseControlPlane(configured: string): string {
  let url: URL;
  try {
    url = new URL(configured);
  } catch {
    throw new Error('invalid control plane URL (set https://, or http:// on loopback only)');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('the control plane URL must use https (plain http is allowed only on loopback)');
  }
  const loopback = url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '[::1]';
  if (url.protocol === 'http:' && !loopback) {
    throw new Error('the control plane URL must use https (plain http is allowed only on loopback)');
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

export async function login(options: LoginOptions = {}): Promise<LoginResult> {
  const configured = options.controlPlane ?? process.env.STRATA_CONTROL_PLANE;
  if (!configured) throw new Error('no control plane: pass --control-plane <url> or set STRATA_CONTROL_PLANE');
  const controlPlane = parseControlPlane(configured);

  const verifier = options.codeVerifier ?? randomBytes(32).toString('base64url');
  if (!/^[A-Za-z0-9_-]{43,128}$/.test(verifier)) {
    throw new Error('code_verifier must be 43–128 base64url characters');
  }
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const timeoutMs = options.timeoutMs ?? LOGIN_TIMEOUT_MS;

  let resolveCode: (code: string) => void = () => undefined;
  let rejectCode: (error: Error) => void = () => undefined;
  const codePromise = new Promise<string>((resolve, reject) => {
    resolveCode = resolve;
    rejectCode = reject;
  });
  // A callback rejection before the race attaches must not surface as an
  // unhandled rejection; the race still sees it.
  void codePromise.catch(() => undefined);
  let settled = false;

  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      // The loopback answers only /callback and consumes the first GET; any
      // other path is ignored while the login waits for its deadline.
      if (url.pathname !== '/callback') return new Response('Not found', { status: 404 });
      if (request.method !== 'GET') {
        return new Response('Method not allowed', { status: 405, headers: { allow: 'GET' } });
      }
      if (settled) return new Response('Ignored', { status: 410 });
      settled = true;
      const code = url.searchParams.get('code');
      if (code === null || code === '') {
        rejectCode(new Error('the login callback carried no code'));
        return new Response('Missing code', { status: 400, headers: { 'cache-control': 'no-store' } });
      }
      resolveCode(code);
      return new Response('<!doctype html><title>Strata</title><p>You may close this window.</p>', {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
      });
    },
  });

  const redirectUri = `http://127.0.0.1:${server.port}/callback`;
  const loginUrl = new URL(`${controlPlane}/_strata/c/login`);
  loginUrl.searchParams.set('code_challenge', challenge);
  loginUrl.searchParams.set('redirect_uri', redirectUri);

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      rejectCode(new Error(`login timed out after ${timeoutMs} ms waiting for the loopback callback`));
      reject(new Error(`login timed out after ${timeoutMs} ms waiting for the loopback callback`));
    }, timeoutMs);
  });

  let code: string;
  try {
    const opener = options.openUrl ?? openBrowser;
    try {
      await opener(loginUrl.toString());
    } catch (error) {
      throw new Error(`could not open the browser for ${loginUrl.toString()}: ${error instanceof Error ? error.message : String(error)}`);
    }
    code = await Promise.race([codePromise, timeout]);
  } catch (error) {
    if (timer !== undefined) clearTimeout(timer);
    await server.stop(true);
    throw error instanceof Error ? error : new Error(String(error));
  }
  if (timer !== undefined) clearTimeout(timer);
  // Let the loopback answer the browser arrive before the listener closes.
  await new Promise<void>((resolveSleep) => {
    setTimeout(() => resolveSleep(), 20);
  });
  await server.stop(true);

  // R2 contract (A2): POST /_strata/c/cli/token with {code, code_verifier}.
  // A wrong verifier answers 400 AND the code is spent; a replay answers 400.
  // Redirects are refused and the exchange is bounded.
  let response: Response;
  try {
    response = await fetch(`${controlPlane}/_strata/c/cli/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code, code_verifier: verifier }),
      redirect: 'error',
      signal: AbortSignal.timeout(TOKEN_EXCHANGE_TIMEOUT_MS),
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      `the token exchange failed (redirects are refused, bounded at ${TOKEN_EXCHANGE_TIMEOUT_MS} ms): ${detail}`,
    );
  }
  if (!response.ok) {
    throw new Error(`the control plane refused the token exchange (HTTP ${response.status})`);
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new Error('the control plane returned a non-JSON token response');
  }
  const token = parseToken(body);
  const path = configPath();
  storeToken(path, {
    control_plane: controlPlane,
    access_token: token.access_token,
    token_type: token.token_type,
    expires_in: token.expires_in,
  });
  return { config_path: path, control_plane: controlPlane };
}
