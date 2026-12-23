/**
 * C1 — the compile ingest relay (design v0.8 §8.2, §3.1; K2, K15, K18; L1, L2).
 *
 * `POST /_strata/c/registry/builds/<id>/ingest`: the site's operator token
 * authenticates the call (R2's registry API shape — an unknown or wrong token
 * is the one 404) and is the same token the control plane unseals from the
 * registry's secrets to call the site's `POST /_strata/admin/compile`. The
 * batch is forwarded unchanged; the build row is finalised `active` with the
 * counts and audit ids in its receipt, or `refused` with the reason.
 *
 * ASSUMPTION (§8.2, L1): the build credential's minting/verification is not in
 * this lane (no registry migration), so the relay takes the site operator
 * token here, as R2's registry API does. A static site has no server to relay
 * to; its in-process ingest needs the site binding (not in this lane), so a
 * static build is refused with the reason rather than pretended landed.
 */
import { readCappedText } from '../body-limit';
import {
  claimBuildForIngest,
  getBuild,
  INGEST_CLAIM_MARKER,
  markBuildFailed,
  markBuildIngested,
  markBuildRefused,
  refuseUnclaimedBuild,
} from '../store/registry/builds';
import { getProject } from '../store/registry/projects';
import { listSecrets, withSecret } from '../store/registry/secrets';
import { getSite } from '../store/registry/sites';
import type { RegistryAuth } from './auth';
import type { ControlEnv } from './env';
import { jsonNotFound, jsonResponse, jsonUnauthorized, methodNotAllowed, parseId } from './http';

/** §8.2: the batch transport is capped at 8 MB, checked before a parse. */
export const MAX_INGEST_BYTES = 8 * 1024 * 1024;

/** ASSUMPTION (§8.2): the relay's forward to the site times out at 30 s. */
const INGEST_TIMEOUT_MS = 30_000;

const parseJson = (raw: string): unknown => {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
};

export async function buildsIngestRoute(
  request: Request,
  _env: ControlEnv,
  auth: RegistryAuth,
  rawId: string,
): Promise<Response> {
  if (request.method !== 'POST') return methodNotAllowed('POST');
  // K7: the relay takes the site's operator token only; a CLI bearer is 401.
  if (auth.kind !== 'site') return jsonUnauthorized();
  const id = parseId(rawId);
  if (id === null) return jsonNotFound();
  const operator = auth.operator;
  const build = await getBuild(operator, id);
  // K2: another site's build is indistinguishable from a missing one.
  if (!build || build.site_id !== auth.siteId) return jsonNotFound();

  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_INGEST_BYTES) {
    return jsonResponse({ error: 'compile batch over 8 MB' }, 413);
  }
  // M3: stream the body with a running byte count; cancel at the cap.
  const capped = await readCappedText(request, MAX_INGEST_BYTES, 'compile batch over 8 MB');
  if (!('text' in capped)) return jsonResponse({ error: capped.error }, capped.status);
  const raw = capped.text;
  const batch = parseJson(raw);
  if (typeof batch !== 'object' || batch === null || Array.isArray(batch)) {
    return jsonResponse({ error: 'expected a JSON object' }, 400);
  }

  const fields = batch as Record<string, unknown>;
  // F1: the relay takes only an ingest build whose project, commit and sha
  // match the row; anything else is 409 with the row untouched and no fetch.
  if (build.kind !== 'ingest') {
    return jsonResponse({ error: `build ${id} is not an ingest build`, kind: build.kind }, 409);
  }
  if (build.project_id !== null) {
    const project = await getProject(operator, build.project_id);
    // N1: the project must belong to the build's site as well as match its slug.
    if (!project || project.site_id !== build.site_id || fields.project !== project.slug) {
      return jsonResponse({ error: `batch project does not match build ${id}` }, 409);
    }
  }
  if (build.source_commit !== null && fields.source_commit !== build.source_commit) {
    return jsonResponse({ error: `batch source_commit does not match build ${id}` }, 409);
  }
  if (build.compiler_sha256 !== null && fields.compiler_sha256 !== build.compiler_sha256) {
    return jsonResponse({ error: `batch compiler_sha256 does not match build ${id}` }, 409);
  }
  if (build.state !== 'running') {
    return jsonResponse({ error: `build ${id} is not running`, state: build.state }, 409);
  }
  if (build.receipt_json === INGEST_CLAIM_MARKER) {
    return jsonResponse(
      { error: `build ${id} is already claimed; ingest outcome unknown`, state: build.state, claimed: true },
      409,
    );
  }
  // M2: preflight refusals end the build only when no request has claimed it;
  // a claim that raced this preflight wins and the refusal is a 409.
  if (build.mode !== 'server') {
    const reason = 'static site ingest is not wired through the relay';
    await refuseUnclaimedBuild(operator, id, reason);
    return jsonResponse({ error: reason, refused: true }, 409);
  }
  const site = await getSite(operator, build.site_id);
  if (!site || !site.domain) {
    const reason = `site ${build.site_id} has no domain for the compile relay`;
    await refuseUnclaimedBuild(operator, id, reason);
    return jsonResponse({ error: reason, refused: true }, 409);
  }
  const base = site.domain.includes('://') ? site.domain : `https://${site.domain}`;
  let url: URL;
  try {
    url = new URL(`${base.replace(/\/+$/, '')}/_strata/admin/compile`);
  } catch {
    const reason = `site ${build.site_id} has a bad domain for the compile relay`;
    await refuseUnclaimedBuild(operator, id, reason);
    return jsonResponse({ error: reason, refused: true }, 409);
  }
  // F6: the token never leaves over cleartext; refuse before unsealing it.
  if (url.protocol !== 'https:') {
    const reason = `site ${build.site_id} must use https for the compile relay`;
    await refuseUnclaimedBuild(operator, id, reason);
    return jsonResponse({ error: reason, refused: true }, 409);
  }
  const secret = (await listSecrets(operator, build.site_id)).find((row) => row.kind === 'site_operator');
  if (!secret) {
    const reason = `site ${build.site_id} has no operator token secret`;
    await refuseUnclaimedBuild(operator, id, reason);
    return jsonResponse({ error: reason, refused: true }, 409);
  }
  // F2: claim the build before forwarding; only the claim winner fetches.
  const claimed = await claimBuildForIngest(operator, id, INGEST_CLAIM_MARKER);
  if (!claimed) {
    return jsonResponse({ error: `build ${id} is already claimed`, state: 'running' }, 409);
  }
  let outcome: { status: number; text: string };
  // N2: a throw before the fetch (the unseal) is a known non-event — fail the
  // build; a throw during/after the fetch is outcome unknown — keep running+claimed.
  let sent = false;
  try {
    outcome = await withSecret(operator, secret.id, async (token) => {
      sent = true;
      const response = await fetch(url.toString(), {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: raw,
        redirect: 'manual',
        signal: AbortSignal.timeout(INGEST_TIMEOUT_MS),
      });
      return { status: response.status, text: await response.text() };
    });
  } catch (error) {
    if (!sent) {
      console.error(
        `compile relay build=${id} unseal failed`,
        error instanceof Error ? error.message : 'unknown',
      );
      await markBuildFailed(operator, id, 'compile relay could not unseal the site token');
      return jsonResponse({ error: 'compile relay could not unseal the site token' }, 502);
    }
    // F3: a fetch error leaves the build running and claimed; outcome unknown.
    console.error(`compile relay build=${id} fetch failed`, error instanceof Error ? error.message : 'unknown');
    return jsonResponse({ error: 'compile relay fetch failed' }, 502);
  }
  const parsed = parseJson(outcome.text) as
    | { pages?: unknown; revisions?: unknown; audit_ids?: unknown; conflicts?: unknown; error?: unknown }
    | undefined;
  if (
    outcome.status >= 200 &&
    outcome.status < 300 &&
    parsed &&
    typeof parsed.pages === 'number' &&
    typeof parsed.revisions === 'number' &&
    Array.isArray(parsed.audit_ids) &&
    typeof parsed.conflicts === 'number'
  ) {
    const receipt = JSON.stringify({
      pages: parsed.pages,
      revisions: parsed.revisions,
      audit_ids: parsed.audit_ids,
      conflicts: parsed.conflicts,
    });
    try {
      await markBuildIngested(operator, id, receipt);
    } catch (error) {
      // F3: the site committed but the receipt write failed; keep running+claimed.
      console.error(
        `compile relay build=${id} receipt write failed pages=${parsed.pages} revisions=${parsed.revisions} conflicts=${parsed.conflicts} audit_ids=${JSON.stringify(parsed.audit_ids)}`,
        error instanceof Error ? error.message : 'unknown',
      );
      return jsonResponse({ error: 'compile ingest receipt could not be recorded' }, 502);
    }
    return jsonResponse({
      ingested: parsed.pages,
      revisions: parsed.revisions,
      audit_ids: parsed.audit_ids,
      conflicts: parsed.conflicts,
    });
  }
  const reason =
    typeof parsed?.error === 'string' && parsed.error !== ''
      ? parsed.error
      : `site answered ${outcome.status}`;
  // F3: only a confirmed site 4xx refuses the build; 5xx, redirects and
  // malformed answers keep it running and claimed (outcome unknown).
  if (outcome.status >= 400 && outcome.status < 500) {
    await markBuildRefused(operator, id, reason);
    return jsonResponse({ error: reason, refused: true }, 400);
  }
  console.error(`compile relay build=${id} site answered ${outcome.status}`);
  return jsonResponse({ error: reason, refused: false }, 502);
}
