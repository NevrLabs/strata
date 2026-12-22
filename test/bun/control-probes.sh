#!/usr/bin/env bash
# R2: HTTP probes for the control plane's Bun entry (design v0.8 §3.1, §11 R2;
# K7, K15, §8, D2/D4/D6). The same cases the Worker's vitest proves, by name:
# the registry API's bearer gate (K7), the site token's one 404 (K15), the
# CLI's one-time code (a wrong verifier is 400 and spent; a replay is 400),
# the operators seeded at boot, and the §8 header set.
#
# Run from the repository root. Environment: BASE (http://127.0.0.1:4602),
# DATA_DIR (the control data directory holding registry.db), SITE_TOKEN (the
# fixture site's operator token), BEARER_KEYS (the server's STRATA_BEARER_KEYS).
set -uo pipefail

BASE=${STRATA_PROBE_BASE:-${BASE:-}}
[ -n "$BASE" ] || { echo "BASE or STRATA_PROBE_BASE is required" >&2; exit 1; }
DATA_DIR=${DATA_DIR:?DATA_DIR}
SITE_TOKEN=${SITE_TOKEN:?SITE_TOKEN}
BEARER_KEYS=${BEARER_KEYS:?BEARER_KEYS}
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
  const db = openBunDb(process.env.DB_FILE);
  const sha = (s) => createHash("sha256").update(s).digest("hex");
  const b64u = (v) => Buffer.from(v).toString("base64url");
  const out = (line) => appendFileSync(process.env.PROBE_ENV, line + "\n");
  await db.prepare("INSERT INTO sites (slug, name, runtime, operator_token_sha256) VALUES (?, ?, ?, ?)").bind("probe-site", "Probe site", "bun", sha(process.env.SITE_TOKEN)).run();
  const site = await db.prepare("SELECT id FROM sites WHERE slug = ?").bind("probe-site").first();
  await db.prepare("INSERT INTO builds (site_id, kind, trigger, mode) VALUES (?, ?, ?, ?)").bind(site.id, "site", "manual", "server").run();
  const build = await db.prepare("SELECT id FROM builds WHERE site_id = ?").bind(site.id).first();
  out("SITE_ID=" + site.id);
  out("BUILD_ID=" + build.id);
  const verifier = "probe-verifier-0123456789abcdefghijklmnopqrstuvwxyz";
  const challenge = b64u(createHash("sha256").update(verifier).digest());
  const expires = Math.floor(Date.now() / 1000) + 300;
  const codes = ["probe-code-wrong-verifier-000000000000000000000000", "probe-code-right-verifier-000000000000000000000000"];
  for (const code of codes) {
    await db.prepare("INSERT INTO cli_codes (code_hash, challenge, session_id_hash, sub, perms_json, expires_at) VALUES (?, ?, ?, ?, ?, ?)").bind(sha(code), challenge, "probe-session", "op-seed-1", JSON.stringify(["site:create", "build:run"]), expires).run();
  }
  out("VERIFIER=" + verifier);
  out("CODE_WRONG=" + codes[0]);
  out("CODE_GOOD=" + codes[1]);
  const current = process.env.BEARER_KEYS.split(",")[0];
  const colon = current.indexOf(":");
  const kid = current.slice(0, colon);
  const key = Buffer.from(current.slice(colon + 1), "base64");
  const now = Math.floor(Date.now() / 1000);
  const mint = (perms) => new SignJWT({ perms }).setProtectedHeader({ alg: "HS256", kid, typ: "JWT" }).setIssuer("strata:control").setAudience("strata-cli").setSubject("op-seed-1").setIssuedAt(now).setExpirationTime(now + 3600).sign(key);
  out("CLI_BEARER=" + (await mint(["site:create", "build:run"])));
  out("CLI_BEARER_NO_CREATE=" + (await mint(["build:run"])));
  out("OP_COUNT=" + (await db.prepare("SELECT count(*) AS n FROM operators").first()).n);
  out("OP_AUDIT_COUNT=" + (await db.prepare("SELECT count(*) AS n FROM registry_audit WHERE action = ?").bind("operator_create").first()).n);
  db.close();
' || { echo "the probe seed failed" >&2; exit 1; }
set -a
# shellcheck disable=SC1090
. "$PROBE_ENV"
set +a

# --- D6: the operators were seeded at boot, once each, audited once -----------
if [ "${OP_COUNT:-}" = 2 ] && [ "${OP_AUDIT_COUNT:-}" = 2 ]; then
  result d6-operators-seeded-at-boot 0 "operators=$OP_COUNT operator_create_rows=$OP_AUDIT_COUNT"
else
  result d6-operators-seeded-at-boot 1 "operators=${OP_COUNT:-none} operator_create_rows=${OP_AUDIT_COUNT:-none}"
fi

# --- K15: no Authorization on the registry API is 401 -------------------------
code=$(status_of "$BASE/_strata/c/registry/builds/$BUILD_ID")
if [ "$code" = 401 ]; then
  result k15-no-authorization-401 0 "status=$code"
else
  result k15-no-authorization-401 1 "status=$code"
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

exit $fail
