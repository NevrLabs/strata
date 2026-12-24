/**
 * The Bun server entry (design v0.8 §2.1, §11 B2): `Bun.serve` +
 * Astro's `app.render(Request)`; no Node adapter and no `http` shim. Only
 * manifest-approved `dist/client` files are served from disk on GET/HEAD;
 * every other request, including a miss and `/_headers`, reaches `app.render`,
 * so there is no proxy-generated 404. Asset responses carry the headers in
 * `dist/client/_headers` (the build copies `public/_headers` there), as Workers
 * Static Assets would apply them.
 *
 * Settings: `STRATA_DATA_DIR` (required), `HOST` (loopback by default — the listener
 * is cleartext, so expose it only behind the proxy that terminates TLS), `PORT`.
 */
import { createApp } from 'astro/app/entrypoint';
import { lstatSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { CSP } from '../csp';
import { closeBunEnv, initBunEnv } from '../store/bun-env';
import { expectedHostMatches } from './host';
import { loadWitness } from './witness';

const IMMUTABLE = 'public, max-age=31536000, immutable';
const NO_STORE = 'private, no-store';

const app = createApp({ streaming: true });
const manifest = app.manifest;
const clientDir = resolve(fileURLToPath(manifest.buildClientDir));

interface HeaderRule {
  pattern: string;
  headers: [name: string, value: string][];
}

/** The smallest `_headers` reader: a path line, then indented `Name: value` lines. */
function parseHeaders(text: string): HeaderRule[] {
  const rules: HeaderRule[] = [];
  let current: HeaderRule | null = null;
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;
    if (!/^\s/.test(line)) {
      current = { pattern: trimmed, headers: [] };
      rules.push(current);
    } else if (current) {
      const colon = line.indexOf(':');
      if (colon > 0) current.headers.push([line.slice(0, colon).trim(), line.slice(colon + 1).trim()]);
    }
  }
  return rules;
}

function loadHeaderRules(): HeaderRule[] {
  const path = join(clientDir, '_headers');
  try {
    lstatSync(path);
  } catch (error) {
    // No policy entry at all: nothing to apply.
    if ((error as { code?: unknown } | null)?.code === 'ENOENT') return [];
    throw error;
  }
  // An entry that exists but cannot be read — a dangling link, a permission — is a
  // broken install: fail closed at boot, never serve assets without their policy.
  return parseHeaders(readFileSync(path, 'utf8'));
}

const headerRules = loadHeaderRules();

/**
 * A3: the build's version witness, read once at boot from
 * `dist/client/_strata/build-id` (like `_headers`, absent means no witness and
 * the one 404). Nothing else under `/_strata/*` is served from `dist/client`.
 */
const witness = loadWitness(clientDir);

/** A `_headers` path rule: exact, or a `/*` prefix. */
function matches(pattern: string, pathname: string): boolean {
  if (pattern === pathname) return true;
  return pattern.endsWith('/*') && pathname.startsWith(pattern.slice(0, -1));
}

const errorHeaders = (): Headers =>
  new Headers({
    'content-type': 'text/plain; charset=utf-8',
    'cache-control': NO_STORE,
    'referrer-policy': 'same-origin',
    'x-content-type-options': 'nosniff',
    'content-security-policy': CSP,
  });

/** Manifest-approved assets only; `null` means "pass the request to Astro". */
function serveAsset(request: Request, url: URL): Response | null {
  if (request.method !== 'GET' && request.method !== 'HEAD') return null;
  const assets = manifest.assets;
  let pathname = url.pathname;
  if (pathname === '/_headers' || pathname.startsWith('/_strata/')) return null;
  if (!assets.has(pathname)) {
    try {
      const decoded = decodeURIComponent(pathname);
      if (decoded === '/_headers' || decoded.startsWith('/_strata/') || !assets.has(decoded)) return null;
      pathname = decoded;
    } catch {
      return null;
    }
  }
  const key = pathname.replace(/^\/+/, '');
  const path = resolve(clientDir, key);
  if (path !== clientDir && !path.startsWith(`${clientDir}/`)) return null;
  let info;
  try {
    info = lstatSync(path);
  } catch {
    return null;
  }
  if (!info.isFile()) return null;

  // Only hashed `_astro/*` output is cacheable (K5); other client files are
  // not sent with a long cache. `_headers` rules win over these defaults.
  const hashed = key.startsWith(`${manifest.assetsDir}/`);
  const headers = new Headers({
    'content-type': Bun.file(path).type || 'application/octet-stream',
    'content-length': String(info.size),
    'cache-control': hashed ? IMMUTABLE : NO_STORE,
  });
  for (const rule of headerRules) {
    if (!matches(rule.pattern, pathname)) continue;
    for (const [name, value] of rule.headers) headers.set(name, value);
  }
  if (request.method === 'HEAD') return new Response(null, { status: 200, headers });
  return new Response(Bun.file(path) as unknown as BodyInit, { status: 200, headers });
}

async function handle(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const expectedHost = (process.env.STRATA_EXPECTED_HOST ?? '').trim();
  if (expectedHost !== '' && !expectedHostMatches(expectedHost, request.headers.get('host'))) {
    // B2: never dispatch the requested path for an unknown Host — render one
    // fixed miss (`/404` through the same renderer), anonymous, and answer with
    // its status, headers and bytes.
    const headers = new Headers(request.headers);
    headers.delete('cookie');
    headers.delete('authorization');
    const method = request.method === 'HEAD' ? 'HEAD' : 'GET';
    const miss = new URL('/404', url.origin);
    try {
      return await app.render(new Request(miss, { method, headers }), {
        locals: {},
        addCookieHeader: true,
      });
    } catch (error) {
      console.error(`strata-bun: ${request.method} ${url.pathname} failed`, error);
      return new Response('Internal Server Error', { status: 500, headers: errorHeaders() });
    }
  }
  try {
    if (witness !== null && url.pathname === '/_strata/build-id' && (request.method === 'GET' || request.method === 'HEAD')) {
      return new Response(request.method === 'HEAD' ? null : witness, {
        status: 200,
        headers: {
          'content-type': 'text/plain; charset=utf-8',
          'content-length': String(new TextEncoder().encode(witness).length),
          'cache-control': NO_STORE,
          'x-content-type-options': 'nosniff',
        },
      });
    }
    const asset = serveAsset(request, url);
    if (asset) return asset;
    return await app.render(request, { locals: {}, addCookieHeader: true });
  } catch (error) {
    console.error(`strata-bun: ${request.method} ${url.pathname} failed`, error);
    return new Response('Internal Server Error', { status: 500, headers: errorHeaders() });
  }
}

const dataDir = process.env.STRATA_DATA_DIR;
if (!dataDir) throw new Error('strata-bun: STRATA_DATA_DIR is required (the directory holding db.sqlite and files/)');
const startedAt = Date.now();
// Boot contract (H2): initBunEnv validates the tree, reads the env file once (a
// conflicting process setting or a missing STRATA_EXPECTED_HOST refuses), then
// migrates; the listener appears only after all of it succeeds.
initBunEnv(dataDir);

// Loopback unless the operator says otherwise: `HOST=0.0.0.0` belongs behind the proxy.
const hostname = process.env.HOST ?? '127.0.0.1';
const port = Number(process.env.PORT ?? 4321);
const server = Bun.serve({ hostname, port, fetch: handle });
console.log(
  `strata-bun: listening on http://${hostname}:${server.port} (data ${dataDir}, boot ${Date.now() - startedAt}ms)`,
);

let closing = false;
const shutdown = async (signal: string): Promise<void> => {
  if (closing) return;
  closing = true;
  console.log(`strata-bun: ${signal} received, stopping`);
  await server.stop(true);
  closeBunEnv();
  console.log('strata-bun: stopped');
};
process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});
process.on('SIGINT', () => {
  void shutdown('SIGINT');
});
