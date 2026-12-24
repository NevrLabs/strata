#!/usr/bin/env bash
# R2: HTTP probes for the control plane's Bun entry (design v0.8 §3.1, §11 R2;
# K7, K8, K15, §8, D2/D4/D6). The same cases the Worker's vitest proves, by
# name: the registry API's bearer gate (K7), the site token's one 404 (K15),
# the CLI's one-time code (a wrong verifier is 400 and spent; a replay is 400;
# malformed/expired spent), the operator seed at boot, the BFF's login,
# callback, logout and renewal paths, the public origin and the §8 headers.
#
# Run from the repository root. Environment: BASE (http://127.0.0.1:4602),
# DATA_DIR (the control data directory holding registry.db), SITE_TOKEN (the
# fixture site's operator token), BEARER_KEYS (the server's STRATA_BEARER_KEYS),
# IDP_URL (the fake OIDC provider the control server points at).
set -uo pipefail

BASE=${STRATA_PROBE_BASE:-${BASE:-}}
[ -n "$BASE" ] || { echo "BASE or STRATA_PROBE_BASE is required" >&2; exit 1; }
DATA_DIR=${DATA_DIR:?DATA_DIR}
SITE_TOKEN=${SITE_TOKEN:?SITE_TOKEN}
BEARER_KEYS=${BEARER_KEYS:?BEARER_KEYS}
IDP_URL=${IDP_URL:?IDP_URL}
DB_FILE="$DATA_DIR/registry.db"
PROBE_ENV="$DATA_DIR/probe.env"
fail=0

result() {
  local label=$1 rc=$2
  shift 2
  echo "R2_RESULT label=$label rc=$rc $*"
  [ "$rc" = 0 ] || fail=1
}

hval() { # file header-name
  tr -d '\r' <"$1" | grep -i "^$2:" | head -1 | sed 's/^[^:]*: *//' || true
}

cookie_pair() { # file → the first Set-Cookie name=value pair
  tr -d '\r' <"$1" | grep -i '^set-cookie:' | head -1 | sed 's/^[^:]*: *//; s/;.*//' || true
}

status_of() { # curl-args... → prints the HTTP status
  curl -s -o /dev/null -w '%{http_code}' "$@" 2>/dev/null || echo 000
}

# --- seed the registry rows the probes need (the store's own Bun facade) ------
: >"$PROBE_ENV" || { echo "cannot write $PROBE_ENV" >&2; exit 1; }
DB_FILE="$DB_FILE" SITE_TOKEN="$SITE_TOKEN" BEARER_KEYS="$BEARER_KEYS" PROBE_ENV="$PROBE_ENV" bun -e '
  import { openBunDb } from "./src/store/bun-db";
  import { createHash } from "node:crypto";
  import { appendFileSync } from "node:fs";
  import { SignJWT } from "jose";
  import { createSession } from "./src/auth/sessions";
  import { sha256Hex } from "./src/auth/cookies";
  const db = openBunDb(process.env.DB_FILE);
  const sha = (s) => createHash("sha256").update(s).digest("hex");
  const b64u = (v) => Buffer.from(v).toString("base64url");
  const out = (line) => appendFileSync(process.env.PROBE_ENV, line + "\n");
  const now = Math.floor(Date.now() / 1000);
  await db.prepare("INSERT INTO sites (slug, name, runtime, operator_token_sha256) VALUES (?, ?, ?, ?)").bind("probe-site", "Probe site", "bun", sha(process.env.SITE_TOKEN)).run();
  const site = await db.prepare("SELECT id FROM sites WHERE slug = ?").bind("probe-site").first();
  await db.prepare("INSERT INTO builds (site_id, kind, trigger, mode) VALUES (?, ?, ?, ?)").bind(site.id, "site", "manual", "server").run();
  const build = await db.prepare("SELECT id FROM builds WHERE site_id = ?").bind(site.id).first();
  out("SITE_ID=" + site.id);
  out("BUILD_ID=" + build.id);
  // G4: every seeded code is bound to a real live session (and op-seed-1 was seeded at boot).
  const sessionId = await createSession({ DB: db }, {
    sub: "op-seed-1", name: "Seed One", clearance: 1,
    perms: ["site:create", "build:run"], refreshEnc: null, idTokenEnc: null,
    accessExp: now + 300, expiresAt: now + 3600,
  });
  const sessionHash = await sha256Hex(sessionId);
  out("SESSION_ID=" + sessionId);
  const verifier = "probe-verifier-0123456789abcdefghijklmnopqrstuvwxyz";
  const challenge = b64u(createHash("sha256").update(verifier).digest());
  const codes = {
    CODE_WRONG: "probe-code-wrong-verifier-000000000000000000000000",
    CODE_GOOD: "probe-code-right-verifier-000000000000000000000000",
    CODE_MALFORMED: "probe-code-malformed-verifier-00000000000000000000",
    CODE_EXPIRED: "probe-code-expired-000000000000000000000000000000",
  };
  for (const [name, code] of Object.entries(codes)) {
    const expires = name === "CODE_EXPIRED" ? now - 10 : now + 300;
    await db.prepare("INSERT INTO cli_codes (code_hash, challenge, session_id_hash, sub, perms_json, expires_at) VALUES (?, ?, ?, ?, ?, ?)").bind(sha(code), challenge, sessionHash, "op-seed-1", JSON.stringify(["site:create", "build:run"]), expires).run();
    out(name + "=" + code);
  }
  out("VERIFIER=" + verifier);
  out("CHALLENGE=" + challenge);
  const current = process.env.BEARER_KEYS.split(",")[0];
  const colon = current.indexOf(":");
  const kid = current.slice(0, colon);
  const key = Buffer.from(current.slice(colon + 1), "base64");
  const mint = (perms) => new SignJWT({ perms }).setProtectedHeader({ alg: "HS256", kid, typ: "JWT" }).setIssuer("strata:control").setAudience("strata-cli").setSubject("op-seed-1").setIssuedAt(now).setExpirationTime(now + 3600).sign(key);
  out("CLI_BEARER=" + (await mint(["site:create", "build:run"])));
  out("CLI_BEARER_NO_CREATE=" + (await mint(["build:run"])));
  out("CLI_BEARER_NO_BUILD=" + (await mint(["site:create"])));
  out("OP_COUNT=" + (await db.prepare("SELECT count(*) AS n FROM operators").first()).n);
  out("OP_AUDIT_COUNT=" + (await db.prepare("SELECT count(*) AS n FROM registry_audit WHERE action = ?").bind("operator_create").first()).n);
  db.close();
' || { echo "the probe seed failed" >&2; exit 1; }
set -a
# shellcheck disable=SC1090
. "$PROBE_ENV"
set +a

db_count() { # table → count(*) on the registry database
  DB_FILE="$DB_FILE" TABLE="$1" bun -e '
    import { openBunDb } from "./src/store/bun-db";
    const db = openBunDb(process.env.DB_FILE);
    try {
      const row = await db.prepare("SELECT count(*) AS n FROM " + process.env.TABLE).first();
      console.log(Number(row.n));
    } finally { db.close(); }
  '
}

cli_code_count() { # code → number of cli_codes rows for sha256(code)
  DB_FILE="$DB_FILE" CODE="$1" bun -e '
    import { openBunDb } from "./src/store/bun-db";
    import { createHash } from "node:crypto";
    const db = openBunDb(process.env.DB_FILE);
    try {
      const hash = createHash("sha256").update(process.env.CODE).digest("hex");
      const row = await db.prepare("SELECT count(*) AS n FROM cli_codes WHERE code_hash = ?").bind(hash).first();
      console.log(Number(row.n));
    } finally { db.close(); }
  '
}

idp_discovery_count() {
  curl -s "$IDP_URL/__stats" | grep -o '"discovery":[0-9]*' | cut -d: -f2
}

idp_token_count() {
  curl -s "$IDP_URL/__stats" | grep -o '"token":[0-9]*' | cut -d: -f2
}

# --- D6: the operators were seeded at boot, once each, audited once -----------
if [ "${OP_COUNT:-}" = 2 ] && [ "${OP_AUDIT_COUNT:-}" = 2 ]; then
  result d6-operators-seeded-at-boot 0 "operators=$OP_COUNT operator_create_rows=$OP_AUDIT_COUNT"
else
  result d6-operators-seeded-at-boot 1 "operators=${OP_COUNT:-none} operator_create_rows=${OP_AUDIT_COUNT:-none}"
fi

# --- K7: no Authorization on the registry API is 401 --------------------------
code=$(status_of "$BASE/_strata/c/registry/builds/$BUILD_ID")
if [ "$code" = 401 ]; then
  result k7-no-authorization-401 0 "status=$code"
else
  result k7-no-authorization-401 1 "status=$code"
fi

# --- K7: a cookie on the registry API is 401 ----------------------------------
code=$(status_of -H "Cookie: __Host-strata=probe-session-cookie" "$BASE/_strata/c/registry/builds/$BUILD_ID")
if [ "$code" = 401 ]; then
  result k7-cookie-401 0 "status=$code"
else
  result k7-cookie-401 1 "status=$code"
fi

# --- K7: a cookie beside a valid CLI bearer is 401 ----------------------------
code=$(status_of -H "Authorization: Bearer $CLI_BEARER" -H "Cookie: __Host-strata=probe-session-cookie" "$BASE/_strata/c/registry/builds/$BUILD_ID")
if [ "$code" = 401 ]; then
  result k7-cookie-beside-bearer-401 0 "status=$code"
else
  result k7-cookie-beside-bearer-401 1 "status=$code"
fi

# --- K7: a CLI bearer on GET builds/<id> is 200 with the four headers ---------
code=$(curl -s -o /tmp/r2-build.json -D /tmp/r2-build.hdr -w '%{http_code}' -H "Authorization: Bearer $CLI_BEARER" "$BASE/_strata/c/registry/builds/$BUILD_ID")
build_cc=$(hval /tmp/r2-build.hdr cache-control | tr '[:upper:]' '[:lower:]')
build_ref=$(hval /tmp/r2-build.hdr referrer-policy | tr '[:upper:]' '[:lower:]')
build_nosniff=$(hval /tmp/r2-build.hdr x-content-type-options | tr '[:upper:]' '[:lower:]')
build_csp=$(hval /tmp/r2-build.hdr content-security-policy)
build_id=$(grep -o '"id":[0-9]*' /tmp/r2-build.json | head -1 | cut -d: -f2)
if [ "$code" = 200 ] && [ "$build_id" = "$BUILD_ID" ] && [ "$build_cc" = "private, no-store" ] &&
  [ "$build_ref" = same-origin ] && [ "$build_nosniff" = nosniff ] && [ -n "$build_csp" ]; then
  result k7-cli-bearer-builds-200 0 "status=$code build_id=$build_id cache_control='$build_cc' referrer_policy=$build_ref x_content_type_options=$build_nosniff csp_bytes=${#build_csp}"
else
  result k7-cli-bearer-builds-200 1 "status=$code build_id=${build_id:-none} cache_control='${build_cc:-none}' referrer_policy=${build_ref:-none} x_content_type_options=${build_nosniff:-none} csp_bytes=${#build_csp}"
fi

# --- G8: the build read needs build:run --------------------------------------
code=$(status_of -H "Authorization: Bearer $CLI_BEARER_NO_BUILD" "$BASE/_strata/c/registry/builds/$BUILD_ID")
if [ "$code" = 403 ]; then
  result k7-build-read-needs-build-run 0 "status=$code"
else
  result k7-build-read-needs-build-run 1 "status=$code"
fi

# --- K7: an unknown build id is the one 404 -----------------------------------
code=$(curl -s -o /tmp/r2-missing.json -w '%{http_code}' -H "Authorization: Bearer $CLI_BEARER" "$BASE/_strata/c/registry/builds/999999")
if [ "$code" = 404 ] && grep -q '"error":"not found"' /tmp/r2-missing.json; then
  result k7-cli-bearer-unknown-build-404 0 "status=$code body='$(cat /tmp/r2-missing.json)'"
else
  result k7-cli-bearer-unknown-build-404 1 "status=$code body='$(cat /tmp/r2-missing.json 2>/dev/null)'"
fi

# --- K7: a site token on a CLI route is 401 -----------------------------------
code=$(status_of -H "Authorization: Bearer $SITE_TOKEN" "$BASE/_strata/c/registry/builds/$BUILD_ID")
if [ "$code" = 401 ]; then
  result k7-site-token-on-cli-route-401 0 "status=$code"
else
  result k7-site-token-on-cli-route-401 1 "status=$code"
fi

# --- K7: a CLI bearer on sites/self is 401 ------------------------------------
code=$(status_of -H "Authorization: Bearer $CLI_BEARER" "$BASE/_strata/c/registry/sites/self")
if [ "$code" = 401 ]; then
  result k7-cli-bearer-on-sites-self-401 0 "status=$code"
else
  result k7-cli-bearer-on-sites-self-401 1 "status=$code"
fi

# --- K15: a valid site token on sites/self is 200 with its own row only -------
code=$(curl -s -o /tmp/r2-self.json -w '%{http_code}' -H "Authorization: Bearer $SITE_TOKEN" "$BASE/_strata/c/registry/sites/self")
self_id=$(grep -o '"id":[0-9]*' /tmp/r2-self.json | head -1 | cut -d: -f2)
hashless=yes
grep -q 'operator_token_sha256' /tmp/r2-self.json && hashless=no
leaked=no
grep -q "$SITE_TOKEN" /tmp/r2-self.json && leaked=yes
if [ "$code" = 200 ] && [ "$self_id" = "$SITE_ID" ] && [ "$hashless" = yes ] && [ "$leaked" = no ]; then
  result k15-site-self-200 0 "status=$code site_id=$self_id hash_absent=$hashless token_leaked=$leaked"
else
  result k15-site-self-200 1 "status=$code site_id=${self_id:-none} hash_absent=$hashless token_leaked=$leaked"
fi

# --- K15: an unknown site token is the one 404 --------------------------------
code=$(curl -s -o /tmp/r2-unknown.json -w '%{http_code}' -H "Authorization: Bearer unknown-site-token-0001" "$BASE/_strata/c/registry/sites/self")
if [ "$code" = 404 ] && cmp -s /tmp/r2-unknown.json /tmp/r2-missing.json; then
  result k15-unknown-site-token-404 0 "status=$code body_identical_to_missing=true"
else
  result k15-unknown-site-token-404 1 "status=$code body='$(cat /tmp/r2-unknown.json 2>/dev/null)'"
fi

# --- K15: an unknown site token writes nothing (counts identical before/after) -
ops_before=$(db_count operators)
audits_before=$(db_count registry_audit)
code=$(status_of -H "Authorization: Bearer unknown-site-token-no-write-0001" "$BASE/_strata/c/registry/sites/self")
ops_after=$(db_count operators)
audits_after=$(db_count registry_audit)
if [ "$code" = 404 ] && [ -n "$ops_before" ] && [ "$ops_before" = "$ops_after" ] &&
  [ -n "$audits_before" ] && [ "$audits_before" = "$audits_after" ]; then
  result k15-unknown-token-no-write 0 "status=$code operators=$ops_before->$ops_after registry_audit=$audits_before->$audits_after"
else
  result k15-unknown-token-no-write 1 "status=$code operators=${ops_before:-none}->${ops_after:-none} registry_audit=${audits_before:-none}->${audits_after:-none}"
fi

# --- K7: a wrong code_verifier is 400 and the code is spent -------------------
wrong=$(status_of -X POST -H 'content-type: application/json' \
  --data "{\"code\":\"$CODE_WRONG\",\"code_verifier\":\"${VERIFIER}-wrong\"}" \
  "$BASE/_strata/c/cli/token")
then_right=$(status_of -X POST -H 'content-type: application/json' \
  --data "{\"code\":\"$CODE_WRONG\",\"code_verifier\":\"$VERIFIER\"}" \
  "$BASE/_strata/c/cli/token")
if [ "$wrong" = 400 ] && [ "$then_right" = 400 ]; then
  result k7-wrong-verifier-spent-400 0 "wrong_status=$wrong right_after_status=$then_right"
else
  result k7-wrong-verifier-spent-400 1 "wrong_status=$wrong right_after_status=$then_right"
fi

# --- G2: a malformed (missing) verifier is 400, the code is spent, no row left -
malformed_first=$(status_of -X POST -H 'content-type: application/json' \
  --data "{\"code\":\"$CODE_MALFORMED\"}" "$BASE/_strata/c/cli/token")
malformed_right=$(status_of -X POST -H 'content-type: application/json' \
  --data "{\"code\":\"$CODE_MALFORMED\",\"code_verifier\":\"$VERIFIER\"}" "$BASE/_strata/c/cli/token")
malformed_remaining=$(cli_code_count "$CODE_MALFORMED")
if [ "$malformed_first" = 400 ] && [ "$malformed_right" = 400 ] && [ "$malformed_remaining" = 0 ]; then
  result l12-malformed-verifier-spent 0 "missing_status=$malformed_first right_after_status=$malformed_right remaining=$malformed_remaining"
else
  result l12-malformed-verifier-spent 1 "missing_status=$malformed_first right_after_status=$malformed_right remaining=${malformed_remaining:-none}"
fi

# --- G2: an expired code is 400 and spent -------------------------------------
expired_status=$(status_of -X POST -H 'content-type: application/json' \
  --data "{\"code\":\"$CODE_EXPIRED\",\"code_verifier\":\"$VERIFIER\"}" "$BASE/_strata/c/cli/token")
expired_remaining=$(cli_code_count "$CODE_EXPIRED")
if [ "$expired_status" = 400 ] && [ "$expired_remaining" = 0 ]; then
  result l12-expired-code-spent 0 "status=$expired_status remaining=$expired_remaining"
else
  result l12-expired-code-spent 1 "status=$expired_status remaining=${expired_remaining:-none}"
fi

# --- K7: the good code mints a bearer; its replay is 400 ----------------------
good=$(curl -s -o /tmp/r2-token.json -w '%{http_code}' -X POST -H 'content-type: application/json' \
  --data "{\"code\":\"$CODE_GOOD\",\"code_verifier\":\"$VERIFIER\"}" \
  "$BASE/_strata/c/cli/token")
minted=$(grep -o '"access_token":"[^"]*"' /tmp/r2-token.json | head -1 | cut -d'"' -f4)
token_type=$(grep -o '"token_type":"[^"]*"' /tmp/r2-token.json | head -1 | cut -d'"' -f4)
expires_in=$(grep -o '"expires_in":[0-9]*' /tmp/r2-token.json | head -1 | cut -d: -f2)
replay=$(status_of -X POST -H 'content-type: application/json' \
  --data "{\"code\":\"$CODE_GOOD\",\"code_verifier\":\"$VERIFIER\"}" \
  "$BASE/_strata/c/cli/token")
minted_use=000
if [ -n "$minted" ]; then
  minted_use=$(status_of -H "Authorization: Bearer $minted" "$BASE/_strata/c/registry/builds/$BUILD_ID")
fi
if [ "$good" = 200 ] && [ -n "$minted" ] && [ "$token_type" = Bearer ] && [ "$expires_in" = 3600 ] &&
  [ "$replay" = 400 ] && [ "$minted_use" = 200 ]; then
  result k7-good-code-mints-replay-400 0 "status=$good token_type=$token_type expires_in=$expires_in replay_status=$replay minted_token_use=$minted_use"
else
  result k7-good-code-mints-replay-400 1 "status=$good token_type=${token_type:-none} expires_in=${expires_in:-none} replay_status=$replay minted_token_use=$minted_use token_bytes=${#minted}"
fi

# --- G6: /login refuses a non-loopback redirect_uri before IdP discovery ------
discovery_before=$(idp_discovery_count)
bad_redirect=$(status_of "$BASE/_strata/c/login?code_challenge=$CHALLENGE&redirect_uri=https%3A%2F%2Fevil.example%2Fcb")
discovery_after=$(idp_discovery_count)
if [ "$bad_redirect" = 400 ] && [ -n "$discovery_before" ] && [ "$discovery_before" = "$discovery_after" ]; then
  result l12-redirect-refused-before-discovery 0 "status=$bad_redirect discovery=$discovery_before->$discovery_after"
else
  result l12-redirect-refused-before-discovery 1 "status=$bad_redirect discovery=${discovery_before:-none}->${discovery_after:-none}"
fi

# --- G6: the IdP's garbage id_token is refused with 400 Sign-in failed --------
idp_hdr=/tmp/r2-idp-jwt.hdr
idp_body=/tmp/r2-idp-jwt.body
idp_login=$(curl -s -o /dev/null -D "$idp_hdr" -w '%{http_code}' \
  "$BASE/_strata/c/login?code_challenge=$CHALLENGE&redirect_uri=http%3A%2F%2F127.0.0.1%3A5000%2Fcallback")
idp_loc=$(hval "$idp_hdr" location)
idp_tx=$(cookie_pair "$idp_hdr")
idp_state=$(printf '%s' "$idp_loc" | sed -n 's/.*[?&]state=\([^&]*\).*/\1/p')
sessions_before=$(db_count sessions)
idp_token_before=$(idp_token_count)
idp_callback=$(curl -s -o "$idp_body" -w '%{http_code}' -H "Cookie: $idp_tx" \
  "$BASE/_strata/c/callback?code=idp-garbage&state=$idp_state")
idp_token_after=$(idp_token_count)
sessions_after=$(db_count sessions)
idp_body_text=$(cat "$idp_body")
if [ "$idp_login" = 302 ] && [ -n "$idp_tx" ] && [ "$idp_callback" = 400 ] &&
  [ "$idp_body_text" = "Sign-in failed" ] && [ -n "$idp_token_before" ] &&
  [ "$idp_token_after" = "$((idp_token_before + 1))" ] &&
  [ -n "$sessions_before" ] && [ "$sessions_before" = "$sessions_after" ]; then
  result l12-idp-jwt-refused 0 "login_status=$idp_login callback_status=$idp_callback body='$idp_body_text' token=$idp_token_before->$idp_token_after sessions=$sessions_before->$sessions_after"
else
  result l12-idp-jwt-refused 1 "login_status=$idp_login callback_status=$idp_callback body='$idp_body_text' token=${idp_token_before:-none}->${idp_token_after:-none} tx_present=$([ -n "$idp_tx" ] && echo yes || echo no) sessions=${sessions_before:-none}->${sessions_after:-none}"
fi

# --- G4: a live session renews through /login without the IdP -----------------
renew_hdr=/tmp/r2-renewal.hdr
renew_login=$(curl -s -o /dev/null -D "$renew_hdr" -w '%{http_code}' -H "Cookie: __Host-strata=$SESSION_ID" \
  "$BASE/_strata/c/login?code_challenge=$CHALLENGE&redirect_uri=http%3A%2F%2F127.0.0.1%3A5000%2Fcallback")
renew_loc=$(hval "$renew_hdr" location)
renew_code=$(printf '%s' "$renew_loc" | sed -n 's/.*[?&]code=\([^&]*\).*/\1/p')
renew_redeem=000
if [ -n "$renew_code" ]; then
  renew_redeem=$(status_of -X POST -H 'content-type: application/json' \
    --data "{\"code\":\"$renew_code\",\"code_verifier\":\"$VERIFIER\"}" "$BASE/_strata/c/cli/token")
fi
if [ "$renew_login" = 302 ] && [ -n "$renew_code" ] && [ "$renew_redeem" = 200 ]; then
  result l12-session-renewal 0 "login_status=$renew_login code_present=yes redeem_status=$renew_redeem"
else
  result l12-session-renewal 1 "login_status=$renew_login code_present=$([ -n "$renew_code" ] && echo yes || echo no) redeem_status=$renew_redeem"
fi

# --- G6: the configured public origin wins over forwarded headers -------------
public_hdr=/tmp/r2-public.hdr
public_status=$(curl -s -o /dev/null -D "$public_hdr" -w '%{http_code}' \
  -H 'X-Forwarded-Proto: https' -H 'X-Forwarded-Host: evil.example' "$BASE/_strata/c/login")
public_loc=$(hval "$public_hdr" location)
expected_redirect='redirect_uri=https%3A%2F%2Fcontrol.example.test%2F_strata%2Fc%2Fcallback'
if [ "$public_status" = 302 ] && printf '%s' "$public_loc" | grep -q "$expected_redirect"; then
  result public-origin-configured 0 "status=$public_status redirect_uri=public"
else
  result public-origin-configured 1 "status=$public_status redirect_uri_match=no"
fi

# --- K8: a cross-origin logout POST is 403 ------------------------------------
code=$(status_of -X POST -H "Origin: https://evil.example" -H "Cookie: __Host-strata=$SESSION_ID" "$BASE/_strata/c/logout")
if [ "$code" = 403 ]; then
  result k8-logout-cross-origin-403 0 "status=$code"
else
  result k8-logout-cross-origin-403 1 "status=$code"
fi

# --- K8: the internal request origin is refused behind the public origin ------
sessions_before=$(db_count sessions)
code=$(status_of -X POST -H "Origin: http://127.0.0.1:4602" -H "Cookie: __Host-strata=$SESSION_ID" "$BASE/_strata/c/logout")
sessions_after=$(db_count sessions)
if [ "$code" = 403 ] && [ -n "$sessions_before" ] && [ "$sessions_before" = "$sessions_after" ]; then
  result k8-logout-internal-origin-403 0 "status=$code sessions=$sessions_before->$sessions_after"
else
  result k8-logout-internal-origin-403 1 "status=$code sessions=${sessions_before:-none}->${sessions_after:-none}"
fi

# --- K8: the trusted public origin ends the session (1 -> 0) ------------------
sessions_before=$(db_count sessions)
logout_hdr=/tmp/r2-logout.hdr
logout_status=$(curl -s -o /dev/null -D "$logout_hdr" -w '%{http_code}' -X POST \
  -H "Origin: https://control.example.test" -H "Cookie: __Host-strata=$SESSION_ID" "$BASE/_strata/c/logout")
sessions_after=$(db_count sessions)
logout_cookie=$(tr -d '\r' <"$logout_hdr" | grep -i '^set-cookie:' | grep -c '__Host-strata=;' || true)
if [ "$logout_status" = 200 ] && [ "$logout_cookie" -ge 1 ] && [ "$sessions_before" = 1 ] && [ "$sessions_after" = 0 ]; then
  result k8-logout-public-origin-200 0 "status=$logout_status sessions=$sessions_before->$sessions_after cookie_cleared=yes"
else
  result k8-logout-public-origin-200 1 "status=$logout_status sessions=${sessions_before:-none}->${sessions_after:-none} cookie_cleared=$([ "$logout_cookie" -ge 1 ] && echo yes || echo no)"
fi

# --- H4: a valid id_token completes the callback, a session and a code --------
valid_hdr=/tmp/r2-valid.hdr
valid_login=$(curl -s -o /dev/null -D "$valid_hdr" -w '%{http_code}' \
  "$BASE/_strata/c/login?code_challenge=$CHALLENGE&redirect_uri=http%3A%2F%2F127.0.0.1%3A5000%2Fcallback")
valid_loc=$(hval "$valid_hdr" location)
valid_tx=$(cookie_pair "$valid_hdr")
valid_state=$(printf '%s' "$valid_loc" | sed -n 's/.*[?&]state=\([^&]*\).*/\1/p')
valid_nonce=$(printf '%s' "$valid_loc" | sed -n 's/.*[?&]nonce=\([^&]*\).*/\1/p')
sessions_before=$(db_count sessions)
valid_cb_hdr=/tmp/r2-valid-cb.hdr
valid_cb=$(curl -s -o /dev/null -D "$valid_cb_hdr" -w '%{http_code}' -H "Cookie: $valid_tx" \
  "$BASE/_strata/c/callback?code=nonce%3A$valid_nonce&state=$valid_state")
valid_redirect=$(hval "$valid_cb_hdr" location)
valid_code=$(printf '%s' "$valid_redirect" | sed -n 's/.*[?&]code=\([^&]*\).*/\1/p')
valid_redeem=000
if [ -n "$valid_code" ]; then
  valid_redeem=$(status_of -X POST -H 'content-type: application/json' \
    --data "{\"code\":\"$valid_code\",\"code_verifier\":\"$VERIFIER\"}" "$BASE/_strata/c/cli/token")
fi
sessions_after=$(db_count sessions)
valid_loopback=no
printf '%s' "$valid_redirect" | grep -q '^http://127\.0\.0\.1:5000/callback?code=' && valid_loopback=yes
if [ "$valid_login" = 302 ] && [ -n "$valid_tx" ] && [ "$valid_cb" = 302 ] && [ "$valid_loopback" = yes ] &&
  [ -n "$valid_code" ] && [ "$valid_redeem" = 200 ] &&
  [ -n "$sessions_before" ] && [ "$sessions_after" = "$((sessions_before + 1))" ]; then
  result l12-callback-valid-token-302 0 "login_status=$valid_login callback_status=$valid_cb loopback=yes code_present=yes redeem_status=$valid_redeem sessions=$sessions_before->$sessions_after"
else
  result l12-callback-valid-token-302 1 "login_status=$valid_login callback_status=$valid_cb tx_present=$([ -n "$valid_tx" ] && echo yes || echo no) loopback=$valid_loopback code_present=$([ -n "$valid_code" ] && echo yes || echo no) redeem_status=$valid_redeem sessions=${sessions_before:-none}->${sessions_after:-none}"
fi

# --- K7: /_strata/mcp is 401 for nothing, a cookie, a site token, a CLI bearer -
mcp_none=$(status_of -X POST "$BASE/_strata/mcp")
mcp_cookie=$(status_of -X POST -H "Cookie: __Host-strata=probe-session-cookie" "$BASE/_strata/mcp")
mcp_site=$(status_of -X POST -H "Authorization: Bearer $SITE_TOKEN" "$BASE/_strata/mcp")
mcp_cli=$(status_of -X POST -H "Authorization: Bearer $CLI_BEARER" "$BASE/_strata/mcp")
if [ "$mcp_none" = 401 ] && [ "$mcp_cookie" = 401 ] && [ "$mcp_site" = 401 ] && [ "$mcp_cli" = 401 ]; then
  result k7-mcp-401 0 "none=$mcp_none cookie=$mcp_cookie site=$mcp_site cli=$mcp_cli"
else
  result k7-mcp-401 1 "none=$mcp_none cookie=$mcp_cookie site=$mcp_site cli=$mcp_cli"
fi

# --- K7: POST sites.create — 201 with site:create, 403 without it -------------
created=$(status_of -X POST -H "Authorization: Bearer $CLI_BEARER" -H 'content-type: application/json' \
  --data '{"slug":"probe-registered","name":"Probe registered","runtime":"bun"}' \
  "$BASE/_strata/c/registry/sites")
denied=$(status_of -X POST -H "Authorization: Bearer $CLI_BEARER_NO_CREATE" -H 'content-type: application/json' \
  --data '{"slug":"probe-denied","name":"Probe denied","runtime":"bun"}' \
  "$BASE/_strata/c/registry/sites")
if [ "$created" = 201 ] && [ "$denied" = 403 ]; then
  result k7-sites-create-201-403 0 "created=$created denied=$denied"
else
  result k7-sites-create-201-403 1 "created=$created denied=$denied"
fi

# --- everything else under /_strata/c/ is the one 404 -------------------------
code=$(curl -s -o /tmp/r2-c.json -w '%{http_code}' -H "Authorization: Bearer $CLI_BEARER" "$BASE/_strata/c/")
if [ "$code" = 404 ] && grep -q '"error":"not found"' /tmp/r2-c.json; then
  result one-404-unknown-path 0 "status=$code"
else
  result one-404-unknown-path 1 "status=$code body='$(cat /tmp/r2-c.json 2>/dev/null)'"
fi

# --- C1: the compile ingest relay without a valid site token is the one 404 ---
code=$(curl -s -o /tmp/c1-ingest-404.json -w '%{http_code}' -X POST \
  -H "Authorization: Bearer c1-unknown-token-0001" -H 'content-type: application/json' \
  --data '{"project":"root","source_commit":"c","compiler_sha256":"h","pages":[]}' \
  "$BASE/_strata/c/registry/builds/$BUILD_ID/ingest")
if [ "$code" = 404 ] && cmp -s /tmp/c1-ingest-404.json /tmp/r2-missing.json; then
  result c1-compile-404 0 "status=$code body_identical_to_missing=true"
else
  result c1-compile-404 1 "status=$code body='$(cat /tmp/c1-ingest-404.json 2>/dev/null)'"
fi

exit $fail
