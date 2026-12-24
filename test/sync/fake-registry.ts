/**
 * N3 — a fake control plane for the site-side tests (`src/sync/tick.ts`, the retention step):
 * the three service-API calls a site makes (`src/store/control-plane.ts`), answered over a
 * `fetch` the code takes as a parameter, with the registry's own rules modelled — the site
 * token alone authenticates (K15), a live lease answers 409, the credential release answers
 * 404 without one, the build event answers `created: false` while one is queued, and the completion
 * event ends it (`active`/`failed`) so the next one queues again. Requests to
 * any other origin go to the caller's fetch (the GitHub mock of `test/sync/github.ts`).
 */
import type { ControlPlane } from '../../src/store/control-plane';
import type { GitHubConfig } from '../../src/sync/github';

export const REGISTRY_ORIGIN = 'https://control.test';
/** A throwaway site token for the fake; not a credential. */
export const SITE_TOKEN = 'n3-fake-site-token-0001';

export interface FakeCall {
  method: string;
  path: string;
  body: unknown;
}

export interface FakeRegistry {
  registry: ControlPlane;
  fetch: typeof fetch;
  calls: FakeCall[];
  /** `builds` carries one row per event the fake accepted, with its state: a `queued` row is in flight. */
  state: {
    held: boolean;
    holder: string | null;
    epoch: number;
    released: number;
    buildId: number;
    builds: FakeBuild[];
    finishFailures: number;
    /** The next `build_queued` commits, and its answer is lost: the connection drops, or a 503. */
    dropQueueAnswer: 'network' | 503 | null;
  };
}

export interface FakeBuild {
  id: number;
  state: string;
  kind: string;
  trigger: string;
  created_at: string;
  error_category?: string | null;
  /** The registry scopes its one-queued gate by project (and site and kind). */
  project_id?: number;
}

export function fakeRegistry(
  options: {
    credential?: GitHubConfig;
    held?: boolean;
    alreadyQueued?: boolean;
    github?: typeof fetch;
    finishFailures?: number;
    /** The registry's ids are its own: a test that reads the site's rows by build id starts elsewhere. */
    firstBuildId?: number;
  } = {},
): FakeRegistry {
  const state = {
    held: false,
    holder: null as string | null,
    epoch: 0,
    released: 0,
    buildId: (options.firstBuildId ?? 1) - 1,
    builds: [] as FakeBuild[],
    finishFailures: options.finishFailures ?? 0,
    dropQueueAnswer: null as 'network' | 503 | null,
  };
  // `created_at` as the registry writes it: `datetime('now')`, UTC.
  const now = (): string => new Date().toISOString().slice(0, 19).replace('T', ' ');
  // The registry's rule from the start: one queued ingest of the project is already in flight.
  if (options.alreadyQueued) state.builds.push({ id: 1, state: 'queued', kind: 'ingest', trigger: 'manual', created_at: now(), project_id: 7 });
  const calls: FakeCall[] = [];
  const json = (body: unknown, status = 200): Response =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  const fetchImpl: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.origin !== REGISTRY_ORIGIN) return (options.github ?? fetch)(input, init);
    const raw = await request.text();
    let body: unknown = undefined;
    if (raw !== '') {
      try {
        body = JSON.parse(raw);
      } catch {
        body = raw;
      }
    }
    calls.push({ method: request.method, path: url.pathname, body });
    if (request.headers.get('authorization') !== `Bearer ${SITE_TOKEN}`) return json({ error: 'unauthorized' }, 401);

    if (url.pathname === '/_strata/c/registry/sites/self/lease') {
      if (request.method === 'POST') {
        if (state.held || options.held === true) return json({ error: 'site lease is held' }, 409);
        state.held = true;
        state.holder = String((body as { holder?: unknown } | undefined)?.holder ?? '');
        state.epoch += 1;
        const ttl = Number((body as { ttl?: unknown } | undefined)?.ttl ?? 0);
        return json({ epoch: state.epoch, expires_at: Math.floor(Date.now() / 1000) + ttl });
      }
      if (request.method === 'DELETE') {
        // §4.1: a release names the holder and the epoch that took the lease; another's is 409.
        const release = body as { holder?: unknown; epoch?: unknown } | undefined;
        if (release?.holder !== state.holder || release?.epoch !== state.epoch) return json({ error: 'not the lease holder' }, 409);
        state.released += 1;
        state.held = false;
        state.holder = null;
        return json({ released: true });
      }
    }

    const credential = url.pathname.match(/^\/_strata\/c\/registry\/sites\/self\/projects\/(\d+)\/credential$/);
    if (credential && request.method === 'GET') {
      if (!options.credential) return json({ error: 'not found' }, 404);
      return json({
        app_id: options.credential.appId,
        private_key: options.credential.privateKey,
        installation_id: options.credential.installationId,
      });
    }

    if (url.pathname === '/_strata/c/registry/sites/self/events' && request.method === 'POST') {
      // §6.4 (fix 1): the completion event ends one queued build; an ended or unknown one is refused.
      const event = (body ?? {}) as { type?: unknown; build_id?: unknown; state?: unknown; error_category?: unknown };
      if (event.type === 'build_finished') {
        if (state.finishFailures > 0) {
          state.finishFailures -= 1;
          return json({ error: 'unavailable' }, 503);
        }
        const build = state.builds.find((candidate) => candidate.id === event.build_id);
        if (!build) return json({ error: 'not found' }, 404);
        if (build.state !== 'queued') return json({ error: 'the build already ended' }, 409);
        build.state = String(event.state);
        build.error_category = (event.error_category as string | null | undefined) ?? null;
        // The registry route answers with the row itself.
        return json(build);
      }
      // §6.1: one queued build per project and kind — a second event while one is queued gets that row.
      const projectId = (event as { project_id?: number }).project_id;
      const inFlight = state.builds.find((build) => build.state === 'queued' && build.project_id === projectId);
      let answer: Response;
      if (inFlight) {
        answer = json({ build: inFlight, created: false });
      } else {
        state.buildId = Math.max(state.buildId, ...state.builds.map((build) => build.id)) + 1;
        const build = { id: state.buildId, state: 'queued', kind: 'ingest', trigger: 'manual', created_at: now(), project_id: projectId };
        state.builds.push(build);
        answer = json({ build, created: true }, 201);
      }
      const drop = state.dropQueueAnswer;
      state.dropQueueAnswer = null;
      if (drop === 'network') throw new TypeError('network connection lost');
      return drop === 503 ? json({ error: 'unavailable' }, 503) : answer;
    }
    return json({ error: 'not found' }, 404);
  };

  return { registry: { url: REGISTRY_ORIGIN, token: SITE_TOKEN }, fetch: fetchImpl, calls, state };
}

/** The paths of the fake's calls, in order — the sequence a test asserts. */
export const paths = (fake: FakeRegistry): string[] => fake.calls.map((call) => `${call.method} ${call.path}`);

/** The rejection of a promise that must fail, as the other test helpers spell it. */
export async function rejection(run: Promise<unknown>): Promise<Error> {
  try {
    await run;
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
  throw new Error('expected rejection');
}
