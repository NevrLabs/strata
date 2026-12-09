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

/** GitHub blob content is base64 of UTF-8 bytes; decode back to text. */
function fromBase64(value: string): string {
  const bytes = Uint8Array.from(atob(value), (character) => character.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

function authHeaders(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json' };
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
    headers: { authorization: `Bearer ${jwt}`, accept: 'application/vnd.github+json' },
  });
  if (!response.ok) throw new Error(`installation token failed: ${response.status}`);
  const body = (await response.json()) as { token?: string };
  if (!body.token) throw new Error('installation token missing');
  return body.token;
}

export interface TreeEntry {
  path: string;
  sha: string;
}

/** A branch's head commit SHA. */
export async function getBranchHead(
  repo: string,
  branch: string,
  token: string,
  fetchImpl: typeof fetch,
): Promise<string> {
  const response = await fetchImpl(`${API}/repos/${repo}/git/ref/heads/${branch}`, { headers: authHeaders(token) });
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
): Promise<TreeEntry[]> {
  const response = await fetchImpl(`${API}/repos/${repo}/git/trees/${sha}?recursive=1`, {
    headers: authHeaders(token),
  });
  if (!response.ok) throw new Error(`tree ${sha} failed: ${response.status}`);
  const body = (await response.json()) as { truncated?: boolean; tree?: Array<{ path: string; sha: string; type: string }> };
  if (!body.truncated) {
    return (body.tree ?? []).filter((entry) => entry.type === 'blob').map(({ path, sha: blobSha }) => ({ path, sha: blobSha }));
  }
  return walkTree(repo, sha, token, fetchImpl, '');
}

async function walkTree(
  repo: string,
  sha: string,
  token: string,
  fetchImpl: typeof fetch,
  prefix: string,
): Promise<TreeEntry[]> {
  const response = await fetchImpl(`${API}/repos/${repo}/git/trees/${sha}`, { headers: authHeaders(token) });
  if (!response.ok) throw new Error(`tree ${sha} failed: ${response.status}`);
  const body = (await response.json()) as { tree?: Array<{ path: string; sha: string; type: string }> };
  const out: TreeEntry[] = [];
  for (const entry of body.tree ?? []) {
    const path = prefix === '' ? entry.path : `${prefix}/${entry.path}`;
    if (entry.type === 'blob') out.push({ path, sha: entry.sha });
    else if (entry.type === 'tree') out.push(...(await walkTree(repo, entry.sha, token, fetchImpl, path)));
  }
  return out;
}

/** A blob's content as UTF-8 text. */
export async function getBlob(
  repo: string,
  blobSha: string,
  token: string,
  fetchImpl: typeof fetch,
): Promise<string> {
  const response = await fetchImpl(`${API}/repos/${repo}/git/blobs/${blobSha}`, { headers: authHeaders(token) });
  if (!response.ok) throw new Error(`blob ${blobSha} failed: ${response.status}`);
  const body = (await response.json()) as { content?: string };
  if (typeof body.content !== 'string') throw new Error(`blob ${blobSha} has no content`);
  return fromBase64(body.content);
}
