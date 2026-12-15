#!/usr/bin/env bash
# Spike #46b-2: HTTP parity probes for the Bun server against the Worker's
# smoke assertions (scripts/smoke.sh and the consumer job's K2/K5 lines).
#
# Environment: BASE (http://127.0.0.1:4599), SPIKE_DATA_DIR (the seeded data
# directory), OIDC_ISSUER (the stub IdP), ASSET (a built /_astro/ path).
set -uo pipefail

BASE=${BASE:?BASE url}
DATA_DIR=${SPIKE_DATA_DIR:?SPIKE_DATA_DIR}
ISSUER=${OIDC_ISSUER:?OIDC_ISSUER}
ASSET=${ASSET:?ASSET path}

COOKIE=$(cat "$DATA_DIR/session-cookie.txt")
fail=0

result() {
  local label=$1 rc=$2
  shift 2
  echo "SPIKE_RESULT label=$label rc=$rc $*"
  [ "$rc" = 0 ] || fail=1
}

hval() { # file header-name
  tr -d '\r' <"$1" | grep -i "^$2:" | head -1 | sed 's/^[^:]*: *//' || true
}

audit_count() {
  DB_FILE="$DATA_DIR/db.sqlite" bun -e '
    import { Database } from "bun:sqlite";
    const db = new Database(process.env.DB_FILE);
    console.log(db.query("SELECT count(*) AS n FROM audit WHERE action = ?").get("read").n);
    db.close();
  '
}

run_sql() { # sql-file
  DB_FILE="$DATA_DIR/db.sqlite" SQL_FILE="$1" bun -e '
    import { Database } from "bun:sqlite";
    import { readFileSync } from "node:fs";
    const db = new Database(process.env.DB_FILE);
    db.run(readFileSync(process.env.SQL_FILE, "utf8"));
    db.close();
  '
}

# --- GET / : 302 to /docs/, middleware headers (K2, K5, §8) --------------------
code=$(curl -s -o /dev/null -D /tmp/root.hdr -w '%{http_code}' "$BASE/")
root_loc=$(hval /tmp/root.hdr location)
root_cc=$(hval /tmp/root.hdr cache-control | tr '[:upper:]' '[:lower:]')
root_csp=$(hval /tmp/root.hdr content-security-policy)
root_ref=$(hval /tmp/root.hdr referrer-policy)
if [ "$code" = 302 ] && [ "$root_loc" = /docs/ ] && [ "$root_cc" = "private, no-store" ] &&
  [ -n "$root_csp" ] && [ "$root_ref" = same-origin ]; then
  result root 0 "status=$code location=$root_loc cache_control='$root_cc' referrer_policy=$root_ref csp_bytes=${#root_csp}"
else
  result root 1 "status=$code location=${root_loc:-none} cache_control='${root_cc:-none}' referrer_policy=${root_ref:-none} csp_bytes=${#root_csp}"
  cat /tmp/root.hdr
fi

# --- GET /docs/ : 200, the seeded page rendered, same headers -------------------
code=$(curl -s -o /tmp/docs.html -D /tmp/docs.hdr -w '%{http_code}' "$BASE/docs/")
docs_cc=$(hval /tmp/docs.hdr cache-control)
docs_csp=$(hval /tmp/docs.hdr content-security-policy)
docs_ref=$(hval /tmp/docs.hdr referrer-policy)
docs_nosniff=$(hval /tmp/docs.hdr x-content-type-options)
sentence='rendered through Starlight'
if [ "$code" = 200 ] && grep -q "$sentence" /tmp/docs.html && grep -q 'sl-markdown-content' /tmp/docs.html &&
  [ "$docs_cc" = "private, no-store" ] && [ "$docs_ref" = same-origin ] && [ "$docs_nosniff" = nosniff ] &&
  [ -n "$docs_csp" ] && [ "$root_csp" = "$docs_csp" ]; then
  result docs 0 "status=$code bytes=$(wc -c </tmp/docs.html) cache_control='$docs_cc' csp_equals_root=true referrer_policy=$docs_ref x_content_type_options=$docs_nosniff"
else
  result docs 1 "status=$code bytes=$(wc -c </tmp/docs.html) cache_control='${docs_cc:-none}' csp_equals_root=$([ "$root_csp" = "$docs_csp" ] && echo true || echo false) referrer_policy=${docs_ref:-none} x_content_type_options=${docs_nosniff:-none} sentence=$(grep -q "$sentence" /tmp/docs.html && echo yes || echo no)"
  head -40 /tmp/docs.hdr
fi

# --- K2: hidden level-2 page and a missing page are byte-identical --------------
identical() { # label hidden-url missing-url
  local label=$1 hidden=$2 missing=$3
  local ch cm
  ch=$(curl -s -o /tmp/hidden.out -D /tmp/hidden.hdr -w '%{http_code}' "$hidden")
  cm=$(curl -s -o /tmp/missing.out -D /tmp/missing.hdr -w '%{http_code}' "$missing")
  tr -d '\r' </tmp/hidden.hdr | grep -vi '^date:' | sort >/tmp/hidden.hdr.n
  tr -d '\r' </tmp/missing.hdr | grep -vi '^date:' | sort >/tmp/missing.hdr.n
  local body_same hdr_same
  body_same=$(cmp -s /tmp/hidden.out /tmp/missing.out && echo true || echo false)
  hdr_same=$(cmp -s /tmp/hidden.hdr.n /tmp/missing.hdr.n && echo true || echo false)
  if [ "$ch" = 404 ] && [ "$cm" = 404 ] && [ "$body_same" = true ] && [ "$hdr_same" = true ]; then
    result "$label" 0 "status=$ch body_bytes=$(wc -c </tmp/hidden.out) body_identical=$body_same headers_identical=$hdr_same"
  else
    result "$label" 1 "hidden_status=$ch missing_status=$cm body_identical=$body_same headers_identical=$hdr_same"
    diff /tmp/hidden.hdr.n /tmp/missing.hdr.n | head -10
    diff /tmp/hidden.out /tmp/missing.out | head -5
  fi
}

identical k2-page-hidden-vs-missing "$BASE/docs/internal" "$BASE/docs/nothing-here"
identical k2-api-hidden-vs-missing "$BASE/_strata/api/pages/internal" "$BASE/_strata/api/pages/nothing-here"

# --- API without a token: the exact statuses the Worker answers ------------------
api_missing_code=$(curl -s -o /tmp/api-missing.json -w '%{http_code}' "$BASE/_strata/api/pages/nothing-here")
api_missing_body=$(cat /tmp/api-missing.json)
api_public_code=$(curl -s -o /tmp/api-public.json -w '%{http_code}' "$BASE/_strata/api/pages")
api_docs_code=$(curl -s -o /tmp/api-docs.json -w '%{http_code}' "$BASE/_strata/api/pages/docs/internal")
result api-no-token 0 "hidden_or_missing_docs_prefix_status=$api_docs_code missing_status=$api_missing_code missing_body='$api_missing_body' bare_pages_status=$api_public_code"

# --- HEAD /_astro/<asset>: 200, no body, immutable; GET matches the built file --
head_code=$(curl -s -I -o /tmp/asset.hdr -w '%{http_code}' "$BASE$ASSET")
head_body=$(curl -s -I -o /dev/null -w '%{size_download}' "$BASE$ASSET")
head_cc=$(hval /tmp/asset.hdr cache-control)
head_ct=$(hval /tmp/asset.hdr content-type)
if [ "$head_code" = 200 ] && [ "$head_body" = 0 ] && [ "$head_cc" = "public, max-age=31536000, immutable" ] && [ -n "$head_ct" ]; then
  result asset-head 0 "status=$head_code body_bytes=$head_body cache_control='$head_cc' content_type='$head_ct' asset=$ASSET"
else
  result asset-head 1 "status=$head_code body_bytes=$head_body cache_control='${head_cc:-none}' content_type=${head_ct:-none} asset=$ASSET"
  cat /tmp/asset.hdr
fi
get_code=$(curl -s -o /tmp/asset.get -w '%{http_code}' "$BASE$ASSET")
if [ "$get_code" = 200 ] && cmp -s /tmp/asset.get "dist/client$ASSET"; then
  result asset-get 0 "status=$get_code bytes=$(wc -c </tmp/asset.get) equals_dist_client=true"
else
  result asset-get 1 "status=$get_code bytes=$(wc -c </tmp/asset.get) equals_dist_client=$(cmp -s /tmp/asset.get "dist/client$ASSET" && echo true || echo false)"
fi

# --- GET /_strata/login : 302 to the configured issuer, PKCE + tx cookie --------
code=$(curl -s -o /dev/null -D /tmp/login.hdr -w '%{http_code}' "$BASE/_strata/login")
login_loc=$(hval /tmp/login.hdr location)
login_cookie=$(hval /tmp/login.hdr set-cookie)
case "$login_loc" in
  "$ISSUER"*) prefix_ok=yes ;;
  *) prefix_ok=no ;;
esac
if [ "$code" = 302 ] && [ "$prefix_ok" = yes ] && printf '%s' "$login_loc" | grep -q 'client_id=spike-client' &&
  printf '%s' "$login_loc" | grep -q 'code_challenge_method=S256' &&
  printf '%s' "$login_loc" | grep -q 'redirect_uri=' && printf '%s' "$login_cookie" | grep -q '__Host-strata-tx='; then
  result login 0 "status=$code location_prefix_ok=$prefix_ok issuer_prefix_ok=$prefix_ok location_bytes=${#login_loc} tx_cookie=true"
else
  result login 1 "status=$code location='${login_loc:0:120}' issuer_prefix_ok=$prefix_ok tx_cookie=$(printf '%s' "$login_cookie" | grep -q '__Host-strata-tx=' && echo true || echo false)"
  cat /tmp/login.hdr
fi

# --- A file on disk that is not in the asset manifest reaches app.render --------
code=$(curl -s -o /tmp/nonmanifest.out -w '%{http_code}' "$BASE/not-in-manifest.txt")
if [ "$code" = 404 ] && grep -q 'This page could not be found' /tmp/nonmanifest.out &&
  ! grep -q 'spike-not-an-asset' /tmp/nonmanifest.out; then
  result non-manifest 0 "status=$code rendered_by=app_render file_bytes_served=false body_bytes=$(wc -c </tmp/nonmanifest.out)"
else
  result non-manifest 1 "status=$code body='$(head -c 120 /tmp/nonmanifest.out)'"
fi

# --- K12: is the read audit written before the response is sent? ----------------
before=$(audit_count)
code=$(curl -s -o /tmp/secret.html -H "Cookie: __Host-strata=$COOKIE" -w '%{http_code}' "$BASE/docs/top-secret")
after=$(audit_count)
delta=$((after - before))
if [ "$code" = 200 ] && grep -q 'Level 4 body' /tmp/secret.html && [ "$delta" = 1 ]; then
  result k12-read-audit-row 0 "status=$code audit_delta=$delta (row visible immediately after the response)"
else
  result k12-read-audit-row 1 "status=$code audit_before=$before audit_after=$after delta=$delta"
fi

# Force the audit INSERT to fail: the response must not succeed when the audit
# cannot be written (inline await => the render throws and Astro answers its
# error path; a Worker waitUntil would still answer 200 and log the rejection).
cat >/tmp/spike-fail-audit.sql <<'SQL'
CREATE TRIGGER spike_fail_audit BEFORE INSERT ON audit
BEGIN
  SELECT RAISE(ABORT, 'spike audit failure');
END;
SQL
run_sql /tmp/spike-fail-audit.sql
fail_code=$(curl -s -o /tmp/auditfail.out -D /tmp/auditfail.hdr -H "Cookie: __Host-strata=$COOKIE" -w '%{http_code}' "$BASE/docs/top-secret")
fail_cc=$(hval /tmp/auditfail.hdr cache-control)
printf 'DROP TRIGGER spike_fail_audit;\n' >/tmp/spike-drop-audit.sql
run_sql /tmp/spike-drop-audit.sql
after_drop=$(audit_count)
recover_code=$(curl -s -o /tmp/recover.html -H "Cookie: __Host-strata=$COOKIE" -w '%{http_code}' "$BASE/docs/top-secret")
after_recover=$(audit_count)
if [ "$fail_code" != 200 ] && [ "$recover_code" = 200 ] && [ "$after_recover" = "$((after_drop + 1))" ]; then
  result k12-audit-awaited-inline 0 "audit_insert_failure_status=$fail_code (not 200; cache_control='$fail_cc') recovered_status=$recover_code rows_before=$after_drop rows_after=$after_recover"
else
  result k12-audit-awaited-inline 1 "audit_insert_failure_status=$fail_code recovered_status=$recover_code rows_delta=$((after_recover - after_drop))"
  head -c 200 /tmp/auditfail.out
fi

# --- hidden level-2 page is visible to the cleared cookie reader -----------------
hidden_with_cookie=$(curl -s -o /tmp/internal.html -H "Cookie: __Host-strata=$COOKIE" -w '%{http_code}' "$BASE/docs/internal")
if [ "$hidden_with_cookie" = 200 ] && grep -q 'Hidden at level 2' /tmp/internal.html; then
  result cleared-reader-level2 0 "status=$hidden_with_cookie body_has_level2_page=true"
else
  result cleared-reader-level2 1 "status=$hidden_with_cookie"
fi

exit $fail
