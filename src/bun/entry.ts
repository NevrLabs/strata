/**
 * Spike #46b-2: the Bun server entry (research #51, adapter design item 7).
 * `Bun.serve` + Astro's `app.render(Request)`; no Node adapter and no `http`
 * shim. Only manifest-approved `dist/client` files are served from disk on
 * GET/HEAD; every other request, including a miss, reaches `app.render`, so
 * there is no proxy-generated 404.
 *
 * Settings: `STRATA_DATA_DIR` (required), `HOST`, `PORT`.
 */
import { createApp } from 'astro/app/entrypoint';
import { lstatSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { CSP } from '../csp';
import { closeBunEnv, initBunEnv } from '../store/bun-env';

declare const Bun: {
  file(path: string): { readonly type: string };
  serve(options: {
    hostname: string;
    port: number;
    fetch: (request: Request) => Response | Promise<Response>;
  }): {
    readonly port: number;
    stop(closeActiveConnections?: boolean): Promise<void>;
  };
};

const IMMUTABLE = 'public, max-age=31536000, immutable';
const NO_STORE = 'private, no-store';

const app = createApp({ streaming: true });
const clientDir = resolve(fileURLToPath(app.manifest.buildClientDir));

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
  const assets = app.manifest.assets;
  let pathname = url.pathname;
  if (!assets.has(pathname)) {
    try {
      const decoded = decodeURIComponent(pathname);
      if (!assets.has(decoded)) return null;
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
  // not sent with a long cache.
  const hashed = key.startsWith(`${app.manifest.assetsDir}/`);
  const headers = new Headers({
    'content-type': Bun.file(path).type || 'application/octet-stream',
    'content-length': String(info.size),
    'cache-control': hashed ? IMMUTABLE : NO_STORE,
  });
  if (request.method === 'HEAD') return new Response(null, { status: 200, headers });
  return new Response(Bun.file(path) as unknown as BodyInit, { status: 200, headers });
}

async function handle(request: Request): Promise<Response> {
  const url = new URL(request.url);
  try {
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
// Migrations run once, before the listener exists (research #51, item 5).
initBunEnv(dataDir);

const hostname = process.env.HOST ?? '0.0.0.0';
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
