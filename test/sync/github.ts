/**
 * A fake GitHub API in memory, driven through the Worker's global `fetch`.
 * The reconcile signs a real App JWT with `jose` but the mock never checks it;
 * it answers the token, ref, tree and blob endpoints the sync code calls.
 */

export interface MockFile {
  path: string;
  content: string;
}

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export interface GithubMock {
  fetch: typeof fetch;
  setFiles: (files: MockFile[]) => void;
  setBranch: (branch: string) => void;
  setHeadSha: (sha: string) => void;
}

export function githubMock(repo: string, files: MockFile[] = [], headSha = 'head-sha'): GithubMock {
  const state = { files, headSha, branch: 'main' };
  // A path-like blob SHA would leak slashes into the blob URL; keep it URL-safe.
  const blobSha = (path: string): string => `blob-${path.replace(/\//g, '-')}`;

  const handler: typeof fetch = async (input, init) => {
    const request = input instanceof Request ? new Request(input, init) : new Request(String(input), init);
    const url = new URL(request.url);
    const path = url.pathname;

    if (request.method === 'POST' && path.startsWith('/app/installations/') && path.endsWith('/access_tokens')) {
      return json({ token: 'test-token' });
    }
    if (path === `/repos/${repo}/git/ref/heads/${state.branch}`) {
      return json({ object: { sha: state.headSha, type: 'commit' } });
    }
    if (path === `/repos/${repo}/git/trees/${state.headSha}`) {
      const tree = state.files.map((file) => ({
        path: file.path,
        mode: '100644',
        type: 'blob',
        sha: blobSha(file.path),
      }));
      return json({ sha: state.headSha, truncated: false, tree });
    }
    const blob = path.match(new RegExp(`^/repos/${repo}/git/blobs/([^/]+)$`));
    if (blob) {
      const sha = decodeURIComponent(blob[1]);
      const file = state.files.find((entry) => blobSha(entry.path) === sha);
      if (!file) return json({ message: 'Not Found' }, 404);
      const bytes = new TextEncoder().encode(file.content);
      return json({ content: toBase64(bytes), encoding: 'base64', size: bytes.length, sha });
    }
    return json({ message: 'Not Found' }, 404);
  };

  return {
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
  };
}

/** A synced markdown file with a `title` and `level`, plus a distinguishing body. */
export function doc(name: string, level: number, title?: string): MockFile {
  return {
    path: name,
    content: `---\ntitle: ${title ?? name}\nlevel: ${level}\n---\n# ${title ?? name}\n\nbody of ${name}\n`,
  };
}
