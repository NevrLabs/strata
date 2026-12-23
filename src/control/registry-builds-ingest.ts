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
import { getBuild, markBuildIngested, markBuildRefused } from '../store/registry/builds';
import { listSecrets, withSecret } from '../store/registry/secrets';
import { getSite } from '../store/registry/sites';
import type { RegistryAuth } from './auth';
import type { ControlEnv } from './env';
import { jsonNotFound, jsonResponse, jsonUnauthorized, methodNotAllowed, parseId } from './http';

/** §8.2: the batch transport is capped at 8 MB, checked before a parse. */
export const MAX_INGEST_BYTES = 8 * 1024 * 1024;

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
  let raw: string;
  try {
    raw = await request.text();
  } catch {
    return jsonResponse({ error: 'expected a JSON body' }, 400);
  }
  if (new TextEncoder().encode(raw).length > MAX_INGEST_BYTES) {
    return jsonResponse({ error: 'compile batch over 8 MB' }, 413);
  }
  const batch = parseJson(raw);
  if (typeof batch !== 'object' || batch === null || Array.isArray(batch)) {
    return jsonResponse({ error: 'expected a JSON object' }, 400);
  }

  if (build.state !== 'running') {
    return jsonResponse({ error: `build ${id} is not running`, state: build.state }, 409);
  }
  if (build.mode !== 'server') {
    const reason = 'static site ingest is not wired through the relay';
    await markBuildRefused(operator, id, reason);
    return jsonResponse({ error: reason, refused: true }, 409);
  }
  const site = await getSite(operator, build.site_id);
  if (!site || !site.domain) {
    const reason = `site ${build.site_id} has no domain for the compile relay`;
    await markBuildRefused(operator, id, reason);
    return jsonResponse({ error: reason, refused: true }, 409);
  }
  const secret = (await listSecrets(operator, build.site_id)).find((row) => row.kind === 'site_operator');
  if (!secret) {
    const reason = `site ${build.site_id} has no operator token secret`;
    await markBuildRefused(operator, id, reason);
    return jsonResponse({ error: reason, refused: true }, 409);
  }

  const base = site.domain.includes('://') ? site.domain : `https://${site.domain}`;
  const url = `${base.replace(/\/+$/, '')}/_strata/admin/compile`;
  try {
    const outcome = await withSecret(operator, secret.id, async (token) => {
      const response = await fetch(url, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: raw,
      });
      return { status: response.status, text: await response.text() };
    });
    const parsed = parseJson(outcome.text) as
      | { pages?: unknown; revisions?: unknown; audit_ids?: unknown; error?: unknown }
      | undefined;
    if (
      outcome.status >= 200 &&
      outcome.status < 300 &&
      parsed &&
      typeof parsed.pages === 'number' &&
      typeof parsed.revisions === 'number' &&
      Array.isArray(parsed.audit_ids)
    ) {
      const receipt = JSON.stringify({
        pages: parsed.pages,
        revisions: parsed.revisions,
        audit_ids: parsed.audit_ids,
      });
      await markBuildIngested(operator, id, receipt);
      return jsonResponse({
        ingested: parsed.pages,
        revisions: parsed.revisions,
        audit_ids: parsed.audit_ids,
      });
    }
    const reason =
      typeof parsed?.error === 'string' && parsed.error !== ''
        ? parsed.error
        : `site answered ${outcome.status}`;
    await markBuildRefused(operator, id, reason);
    return jsonResponse(
      { error: reason, refused: true },
      outcome.status >= 400 && outcome.status < 500 ? 400 : 502,
    );
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'compile relay failed';
    await markBuildRefused(operator, id, reason);
    return jsonResponse({ error: reason, refused: true }, 502);
  }
}
