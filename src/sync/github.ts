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

/** F7: one fetch budget per invocation, shared across sources, so a single tick
 * stays under the Workers external-subrequest limit (50 on Free). */
export const MAX_FETCHES = 45;

export class FetchBudget {
  private used = 0;
  constructor(private readonly limit = MAX_FETCHES) {}
  /** Spend one subrequest; false when the budget is already exhausted. */
  spend(): boolean {
    if (this.used >= this.limit) return false;
    this.used += 1;
    return true;
  }
}

/** GitHub blob content is base64 of UTF-8 bytes; decode back to text. */
function fromBase64(value: string): string {
  const bytes = Uint8Array.from(atob(value), (character) => character.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

/**
 * F6: one shared header set for every GitHub call, the token POST included.
 * GitHub rejects requests without a User-Agent (403) and wants the API version.
 */
function githubHeaders(token: string): Record<string, string> {
  return {
    authorization: `Bearer ${token}`,
    accept: 'application/vnd.github+json',
    'user-agent': 'strata-wiki-sync',
    'x-github-api-version': '2022-11-28',
  };
}

/** Sign an App JWT (RS256) that exchanges for an installation access token. */
async function appJwt(cfg: GitHubConfig, nowSeconds = Math.floor(Date.now() / 1000)): Promise<string> {
  const key = await importPKCS8(cfg.privateKey, 'RS256');
  return new SignJWT({})
    .setProtectedHeader({ alg: 'RS256', typ: 'JWT' })
    .setIssuedAt(nowSeconds)
    .setExpirationTime(nowSeconds + 600)
    .setIssuer(cfg.appId)
    .sign(key);
}

export async function installationToken(cfg: GitHubConfig, fetchImpl: typeof fetch): Promise<string> {
  const jwt = await appJwt(cfg);
  const response = await fetchImpl(`${API}/app/installations/${cfg.installationId}/access_tokens`, {
    method: 'POST',
    headers: githubHeaders(jwt),
  });
  if (!response.ok) throw new Error(`installation token failed: ${response.status}`);
  const body = (await response.json()) as { token?: string };
  if (!body.token) throw new Error('installation token missing');
  return body.token;
}

export interface TreeEntry {
  path: string;
  sha: string;
  size: number;
}

type RawTreeEntry = { path: string; sha: string; type: string; size?: number };

const toEntry = (entry: RawTreeEntry): TreeEntry => ({ path: entry.path, sha: entry.sha, size: entry.size ?? 0 });

/** A branch's head commit SHA. */
export async function getBranchHead(
  repo: string,
  branch: string,
  token: string,
  fetchImpl: typeof fetch,
): Promise<string> {
  const response = await fetchImpl(`${API}/repos/${repo}/git/ref/heads/${branch}`, { headers: githubHeaders(token) });
  if (!response.ok) throw new Error(`ref ${repo}/${branch} failed: ${response.status}`);
  const body = (await response.json()) as { object?: { sha?: string } };
  if (!body.object?.sha) throw new Error(`ref ${repo}/${branch} has no head sha`);
  return body.object.sha;
}

/** The whole blob tree. Recursive when possible, non-recursive walk when truncated. */
export async function getTree(
  repo: string,
  sha: string,
  token: string,
  fetchImpl: typeof fetch,
  pathPrefix: string,
  budget: FetchBudget,
): Promise<TreeEntry[]> {
  const response = await fetchImpl(`${API}/repos/${repo}/git/trees/${sha}?recursive=1`, {
    headers: githubHeaders(token),
  });
  if (!response.ok) throw new Error(`tree ${sha} failed: ${response.status}`);
  const body = (await response.json()) as { truncated?: boolean; tree?: RawTreeEntry[] };
  if (!body.truncated) {
    return (body.tree ?? []).filter((entry) => entry.type === 'blob').map(toEntry);
  }
  return walkTree(repo, sha, token, fetchImpl, pathPrefix, budget, '');
}

/** F7: a truncated tree is walked only along `path_prefix`, within the budget. */
async function walkTree(
  repo: string,
  sha: string,
  token: string,
  fetchImpl: typeof fetch,
  pathPrefix: string,
  budget: FetchBudget,
  prefix: string,
): Promise<TreeEntry[]> {
  if (!budget.spend()) throw new Error('sync fetch budget exhausted');
  const response = await fetchImpl(`${API}/repos/${repo}/git/trees/${sha}`, { headers: githubHeaders(token) });
  if (!response.ok) throw new Error(`tree ${sha} failed: ${response.status}`);
  const body = (await response.json()) as { tree?: RawTreeEntry[] };
  const out: TreeEntry[] = [];
  for (const entry of body.tree ?? []) {
    const full = prefix === '' ? entry.path : `${prefix}/${entry.path}`;
    if (entry.type === 'blob') {
      if (pathPrefix === '' || full.startsWith(pathPrefix)) out.push(toEntry({ ...entry, path: full }));
    } else if (entry.type === 'tree' && shouldDescend(full, pathPrefix)) {
      out.push(...(await walkTree(repo, entry.sha, token, fetchImpl, pathPrefix, budget, full)));
    }
  }
  return out;
}

/** Whether a directory at `dir` can hold files under `pathPrefix`. */
function shouldDescend(dir: string, pathPrefix: string): boolean {
  if (pathPrefix === '') return true;
  return pathPrefix.startsWith(`${dir}/`) || dir === pathPrefix || dir.startsWith(`${pathPrefix}/`);
}

/** A blob's content as UTF-8 text. */
export async function getBlob(
  repo: string,
  blobSha: string,
  token: string,
  fetchImpl: typeof fetch,
): Promise<string> {
  const response = await fetchImpl(`${API}/repos/${repo}/git/blobs/${blobSha}`, { headers: githubHeaders(token) });
  if (!response.ok) throw new Error(`blob ${blobSha} failed: ${response.status}`);
  const body = (await response.json()) as { content?: string };
  if (typeof body.content !== 'string') throw new Error(`blob ${blobSha} has no content`);
  return fromBase64(body.content);
}
