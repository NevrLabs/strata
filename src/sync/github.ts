import { importPKCS8, SignJWT } from 'jose';

/**
 * GitHub App authentication and the three Git data calls the reconcile needs.
 * Secrets arrive as a structural interface (like `AuthEnv`), so this module
 * never imports `env` (K1) and unit tests pass a plain object.
 */
export interface GitHubConfig {
  appId: string;
  privateKey: string;
  installationId: string;
}

const API = 'https://api.github.com';

/**
 * §6 limits: one fetch budget per invocation, shared by every source. A
 * deliberate per-tick cost cap (Workers Paid allows far more); a capped first
 * import needs the head, the tree and its blobs, so 45 leaves room for the
 * token and the tree walk.
 */
export const MAX_FETCHES = 45;

/** Subrequests left in this invocation. Mutated by `take`, one per fetch. */
export interface FetchBudget {
  remaining: number;
  /** The tick's deadline and stop signal (N3, M1): every fetch of this budget is abandoned when it aborts. */
  signal?: AbortSignal;
}

export const fetchBudget = (total = MAX_FETCHES, signal?: AbortSignal): FetchBudget => ({ remaining: total, signal });

/** The invocation's fetch budget ran out; the reconcile audits it when a tree walk is the cause. */
export class BudgetExhausted extends Error {
  constructor() {
    super('sync: GitHub fetch budget exhausted');
  }
}

/** Spend one subrequest, or throw: no call past the budget is ever made. */
function take(fetches: FetchBudget): void {
  if (fetches.remaining <= 0) throw new BudgetExhausted();
  fetches.remaining -= 1;
}

/**
 * Every GitHub request carries these: the REST API rejects a request without a
 * `User-Agent` (Workers `fetch` sends none) with 403, and the version header
 * pins the response shape. One helper, so the token POST cannot miss them.
 */
function githubHeaders(token?: string): Record<string, string> {
  return {
    accept: 'application/vnd.github+json',
    'user-agent': 'strata-wiki-sync',
    'x-github-api-version': '2022-11-28',
    ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
  };
}

/** GitHub blob content is base64 of UTF-8 bytes; decode back to text. */
function fromBase64(value: string): string {
  const bytes = Uint8Array.from(atob(value), (character) => character.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

/** Sign an App JWT (RS256) that exchanges for an installation access token. */
async function appJwt(cfg: GitHubConfig, nowSeconds = Math.floor(Date.now() / 1000)): Promise<string> {
  // GitHub issues PKCS#1 keys; `jose` only imports PKCS#8. Say so instead of
  // failing with an uncaught parse error before any source runs.
  if (cfg.privateKey.includes('BEGIN RSA PRIVATE KEY')) {
    throw new Error('sync: private key must be PKCS#8 (openssl pkcs8 -topk8 -nocrypt)');
  }
  const key = await importPKCS8(cfg.privateKey, 'RS256');
  // `iat` 60 s in the past absorbs clock skew; `exp` stays under GitHub's 10 min.
  return new SignJWT({})
    .setProtectedHeader({ alg: 'RS256', typ: 'JWT' })
    .setIssuedAt(nowSeconds - 60)
    .setExpirationTime(nowSeconds + 540)
    .setIssuer(cfg.appId)
    .sign(key);
}

export async function installationToken(
  cfg: GitHubConfig,
  fetchImpl: typeof fetch,
  fetches: FetchBudget,
): Promise<string> {
  const jwt = await appJwt(cfg);
  take(fetches);
  const response = await fetchImpl(`${API}/app/installations/${cfg.installationId}/access_tokens`, {
    method: 'POST',
    headers: githubHeaders(jwt),
    signal: fetches.signal,
  });
  if (!response.ok) throw new Error(`installation token failed: ${response.status}`);
  const body = (await response.json()) as { token?: string };
  if (!body.token) throw new Error('installation token missing');
  return body.token;
}

export interface TreeEntry {
  path: string;
  sha: string;
  /** Blob size in bytes; the tree serves it, so an oversized blob is refused unfetched. */
  size?: number;
}

interface RawTreeEntry {
  path: string;
  sha: string;
  type: string;
  size?: number;
}

/** A branch's head commit SHA. */
export async function getBranchHead(
  repo: string,
  branch: string,
  token: string,
  fetchImpl: typeof fetch,
  fetches: FetchBudget,
): Promise<string> {
  take(fetches);
  const response = await fetchImpl(`${API}/repos/${repo}/git/ref/heads/${branch}`, {
    headers: githubHeaders(token),
    signal: fetches.signal,
  });
  if (!response.ok) throw new Error(`ref ${repo}/${branch} failed: ${response.status}`);
  const body = (await response.json()) as { object?: { sha?: string } };
  if (!body.object?.sha) throw new Error(`ref ${repo}/${branch} has no head sha`);
  return body.object.sha;
}

/**
 * The blob tree. One recursive request when GitHub serves the whole tree; when
 * it truncates, a walk down `pathPrefix` only, one request per directory and
 * still inside the invocation's budget.
 */
export async function getTree(
  repo: string,
  sha: string,
  token: string,
  fetchImpl: typeof fetch,
  pathPrefix: string,
  fetches: FetchBudget,
): Promise<TreeEntry[]> {
  take(fetches);
  const response = await fetchImpl(`${API}/repos/${repo}/git/trees/${sha}?recursive=1`, {
    headers: githubHeaders(token),
    signal: fetches.signal,
  });
  if (!response.ok) throw new Error(`tree ${sha} failed: ${response.status}`);
  const body = (await response.json()) as { truncated?: boolean; tree?: RawTreeEntry[] };
  if (!body.truncated) return blobs(body.tree ?? []);
  return walkTree(repo, sha, token, fetchImpl, pathPrefix, fetches);
}

const toBlob = (entry: RawTreeEntry, prefix: string): TreeEntry => ({
  path: prefix === '' ? entry.path : `${prefix}/${entry.path}`,
  sha: entry.sha,
  size: entry.size,
});

const blobs = (entries: readonly RawTreeEntry[], prefix = ''): TreeEntry[] =>
  entries.filter((entry) => entry.type === 'blob').map((entry) => toBlob(entry, prefix));

/** One non-recursive request: a directory's immediate entries. */
async function rawTree(
  repo: string,
  sha: string,
  token: string,
  fetchImpl: typeof fetch,
  fetches: FetchBudget,
): Promise<RawTreeEntry[]> {
  take(fetches);
  const response = await fetchImpl(`${API}/repos/${repo}/git/trees/${sha}`, {
    headers: githubHeaders(token),
    signal: fetches.signal,
  });
  if (!response.ok) throw new Error(`tree ${sha} failed: ${response.status}`);
  const body = (await response.json()) as { tree?: RawTreeEntry[] };
  return body.tree ?? [];
}

/** Follow `pathPrefix` down, then collect that subtree. */
async function walkTree(
  repo: string,
  sha: string,
  token: string,
  fetchImpl: typeof fetch,
  pathPrefix: string,
  fetches: FetchBudget,
): Promise<TreeEntry[]> {
  let current = sha;
  let dir = '';
  for (const segment of pathPrefix.split('/').filter(Boolean)) {
    const entries = await rawTree(repo, current, token, fetchImpl, fetches);
    const child = entries.find((entry) => entry.type === 'tree' && entry.path === segment);
    if (child === undefined) return []; // the prefix is not in this tree
    current = child.sha;
    dir = dir === '' ? segment : `${dir}/${segment}`;
  }
  return collectTree(repo, current, token, fetchImpl, dir, fetches);
}

async function collectTree(
  repo: string,
  sha: string,
  token: string,
  fetchImpl: typeof fetch,
  prefix: string,
  fetches: FetchBudget,
): Promise<TreeEntry[]> {
  const entries = await rawTree(repo, sha, token, fetchImpl, fetches);
  const out: TreeEntry[] = [];
  for (const entry of entries) {
    if (entry.type === 'blob') out.push(toBlob(entry, prefix));
    else if (entry.type === 'tree') {
      const path = prefix === '' ? entry.path : `${prefix}/${entry.path}`;
      out.push(...(await collectTree(repo, entry.sha, token, fetchImpl, path, fetches)));
    }
  }
  return out;
}

/** A blob's content as UTF-8 text. */
export async function getBlob(
  repo: string,
  blobSha: string,
  token: string,
  fetchImpl: typeof fetch,
  fetches: FetchBudget,
): Promise<string> {
  take(fetches);
  const response = await fetchImpl(`${API}/repos/${repo}/git/blobs/${blobSha}`, {
    headers: githubHeaders(token),
    signal: fetches.signal,
  });
  if (!response.ok) throw new Error(`blob ${blobSha} failed: ${response.status}`);
  const body = (await response.json()) as { content?: string };
  if (typeof body.content !== 'string') throw new Error(`blob ${blobSha} has no content`);
  return fromBase64(body.content);
}
