/**
 * A fake GitHub API in memory, driven through the Worker's global `fetch`.
 * The reconcile signs a real App JWT with `jose` but the mock never checks it;
 * it answers the token, ref, tree and blob endpoints the sync code calls.
 *
 * Like the real API it answers 403 to a request without a `User-Agent`, so a
 * missing header fails in CI instead of only in production.
 */

export interface MockFile {
  path: string;
  content: string;
  /** Overrides the size the tree reports, to exercise the pre-fetch size check. */
  size?: number;
}

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** FNV-1a: the blob sha has to change with the content, as GitHub's does. */
function fnv(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

interface RawEntry {
  path: string;
  sha: string;
  type: 'blob' | 'tree';
  size?: number;
}

export interface GithubMock {
  fetch: typeof fetch;
  setFiles: (files: MockFile[]) => void;
  setBranch: (branch: string) => void;
  setHeadSha: (sha: string) => void;
  /** The recursive tree comes back truncated, forcing the prefix walk. */
  setTruncated: (truncated: boolean) => void;
  /** Called just before a blob is served, so a test can race a web page in. */
  onBlob?: (path: string) => Promise<void> | void;
  /** Per-endpoint request counts, for budget and resume assertions. */
  counts: { token: number; ref: number; tree: number; blob: number };
  /** Every request, with the headers GitHub requires. */
  requests: Array<{ path: string; userAgent: string | null; apiVersion: string | null }>;
}

export function githubMock(repo: string, files: MockFile[] = [], headSha = 'head-sha'): GithubMock {
  const state = { files, headSha, branch: 'main', truncated: false };
  const counts = { token: 0, ref: 0, tree: 0, blob: 0 };
  const requests: GithubMock['requests'] = [];

  // Content only, as GitHub's blob sha is: a pure rename keeps its sha.
  const blobSha = (file: MockFile): string => `blob-${fnv(file.content)}`;

  /** Every directory the files live in, keyed by the sha the mock serves for it. */
  const dirs = (): Map<string, string> => {
    const map = new Map<string, string>();
    for (const file of state.files) {
      const segments = file.path.split('/').slice(0, -1);
      for (let index = 1; index <= segments.length; index += 1) {
        const dir = segments.slice(0, index).join('/');
        map.set(`dir-${fnv(dir)}`, dir);
      }
    }
    return map;
  };

  /** The immediate children of directory `dir` ('' is the repo root). */
  const children = (dir: string): RawEntry[] => {
    const entries = new Map<string, RawEntry>();
    for (const file of state.files) {
      const rest = dir === '' ? file.path : file.path.startsWith(`${dir}/`) ? file.path.slice(dir.length + 1) : '';
      if (rest === '') continue;
      const [head, ...tail] = rest.split('/');
      if (tail.length === 0) {
        entries.set(head, { path: head, type: 'blob', sha: blobSha(file), size: file.size ?? new TextEncoder().encode(file.content).length });
      } else if (!entries.has(head)) {
        const child = dir === '' ? head : `${dir}/${head}`;
        entries.set(head, { path: head, type: 'tree', sha: `dir-${fnv(child)}` });
      }
    }
    // A tree first, then its blobs: a name cannot be both, so this only orders them.
    return [...entries.values()].sort((a, b) => (a.type === b.type ? 0 : a.type === 'tree' ? -1 : 1));
  };

  /** Full paths, as the recursive endpoint returns them. */
  const flatten = (dir: string, prefix: string): RawEntry[] =>
    children(dir).flatMap((entry) => {
      const path = prefix === '' ? entry.path : `${prefix}/${entry.path}`;
      if (entry.type === 'blob') return [{ ...entry, path }];
      const child = dir === '' ? entry.path : `${dir}/${entry.path}`;
      return [{ ...entry, path }, ...flatten(child, path)];
    });

  const handler: typeof fetch = async (input, init) => {
    const request = input instanceof Request ? new Request(input, init) : new Request(String(input), init);
    const url = new URL(request.url);
    const path = url.pathname;
    requests.push({
      path,
      userAgent: request.headers.get('user-agent'),
      apiVersion: request.headers.get('x-github-api-version'),
    });
    // The real API rejects a request with no User-Agent; Workers `fetch` sends none.
    if (!request.headers.get('user-agent')) return json({ message: 'Request forbidden' }, 403);

    if (request.method === 'POST' && path.startsWith('/app/installations/') && path.endsWith('/access_tokens')) {
      counts.token += 1;
      return json({ token: 'test-token' });
    }
    if (path === `/repos/${repo}/git/ref/heads/${state.branch}`) {
      counts.ref += 1;
      return json({ object: { sha: state.headSha, type: 'commit' } });
    }
    const tree = path.match(/^\/repos\/[^/]+\/[^/]+\/git\/trees\/([^/]+)$/);
    if (tree) {
      counts.tree += 1;
      const sha = decodeURIComponent(tree[1]);
      if (url.searchParams.get('recursive') === '1') {
        return json({
          sha,
          truncated: state.truncated,
          tree: state.truncated ? [] : flatten('', ''),
        });
      }
      const dir = sha === state.headSha ? '' : dirs().get(sha);
      if (dir === undefined) return json({ message: 'Not Found' }, 404);
      return json({ sha, tree: children(dir) });
    }
    const blob = path.match(new RegExp(`^/repos/${repo}/git/blobs/([^/]+)$`));
    if (blob) {
      counts.blob += 1;
      const sha = decodeURIComponent(blob[1]);
      const file = state.files.find((entry) => blobSha(entry) === sha);
      if (!file) return json({ message: 'Not Found' }, 404);
      if (mock.onBlob) await mock.onBlob(file.path);
      const bytes = new TextEncoder().encode(file.content);
      return json({ content: toBase64(bytes), encoding: 'base64', size: bytes.length, sha });
    }
    return json({ message: 'Not Found' }, 404);
  };

  const mock: GithubMock = {
    fetch: handler,
    setFiles: (next) => {
      state.files = next;
    },
    setBranch: (branch) => {
      state.branch = branch;
    },
    setHeadSha: (sha) => {
      state.headSha = sha;
    },
    setTruncated: (truncated) => {
      state.truncated = truncated;
    },
    counts,
    requests,
  };
  return mock;
}

/** A synced markdown file with a `title` and `level`, plus a distinguishing body. */
export function doc(name: string, level: number, title?: string): MockFile {
  return {
    path: name,
    content: `---\ntitle: ${title ?? name}\nlevel: ${level}\n---\n# ${title ?? name}\n\nbody of ${name}\n`,
  };
}
