#!/usr/bin/env bash
# B2: HTTP probes for the Bun server (design v0.8 §11): the Worker smoke's
# assertions (K2, K5, §8 headers, login, manifest-only assets, SIGTERM) plus
# the _headers rule on /_astro/* (K4), the never-served /_headers, fail-closed
# read audit (K12), attachments over HTTP (K10/K13) and HEAD parity.
#
# Run from the repository root. Environment: BASE (http://127.0.0.1:4599),
# DATA_DIR (the seeded data directory), OIDC_ISSUER, OIDC_CLIENT_ID, ASSET
# (a built /_astro/ path).
set -uo pipefail

BASE=${STRATA_PROBE_BASE:-${BASE:-}}
[ -n "$BASE" ] || { echo "BASE or STRATA_PROBE_BASE is required" >&2; exit 1; }
CLIENT_DIR=${STRATA_PROBE_CLIENT_DIR:-dist/client}
DATA_DIR=${DATA_DIR:?DATA_DIR}
ISSUER=${OIDC_ISSUER:?OIDC_ISSUER}
CLIENT_ID=${OIDC_CLIENT_ID:?OIDC_CLIENT_ID}
ASSET=${ASSET:?ASSET path}
HEADERS_FILE=${HEADERS_FILE:-public/_headers}
# N9: the planted stray's content marker — the same constant the planters write,
# so the 404 body check is not vacuous outside the repository job.
STRAY_MARKER=${STRATA_PROBE_STRAY_MARKER:-b3-not-an-asset}
# SQL the probes feed the fixture store goes through files private to this run
# (never fixed names in a shared /tmp), each write checked. The statements that
# undo a change exist before the change is made, and run on any exit.
SQL_DIR=$(mktemp -d) || { echo "mktemp -d failed" >&2; exit 1; }
DROP_SQL=$SQL_DIR/drop-audit.sql
RAISE_SQL=$SQL_DIR/raise.sql
on_exit() { # the undoing statements run on any exit; a failed one is reported and fails an otherwise green run
  local status=$?
  if [ -e "$DROP_SQL" ] && ! run_sql "$DROP_SQL" 2>/dev/null; then
    echo "the failing audit trigger could not be dropped from the fixture store" >&2
    status=1
  fi
  if [ -e "$RAISE_SQL" ] && ! run_sql "$RAISE_SQL" 2>/dev/null; then
    echo "the K5 level could not be raised back in the fixture store" >&2
    status=1
  fi
  rm -rf "$SQL_DIR" || { echo "the SQL directory $SQL_DIR could not be removed" >&2; status=1; }
  exit "$status"
}
trap on_exit EXIT

COOKIE=$(cat "$DATA_DIR/session-cookie.txt")
PUBLIC_ATTACHMENT=$(cat "$DATA_DIR/attachment-public-id.txt")
HIDDEN_ATTACHMENT=$(cat "$DATA_DIR/attachment-hidden-id.txt")
fail=0

require_count() { # name value
  case "$2" in
    ''|*[!0-9]*) result "count-$1" 1 "value='$2' (not a nonnegative integer)" ;;
  esac
}

# A failed capture clears its value, so no success line can rest on digits
# a failing command printed; every dependent predicate needs count_ok.
count_ok() { case "$1" in ''|*[!0-9]*) return 1 ;; *) return 0 ;; esac; }

result() {
  local label=$1 rc=$2
  shift 2
  echo "B2_RESULT label=$label rc=$rc $*"
  [ "$rc" = 0 ] || fail=1
}

hval() { # file header-name
  tr -d '\r' <"$1" | grep -i "^$2:" | head -1 | sed 's/^[^:]*: *//' || true
}

audit_count() { # action (default read)
  DB_FILE="$DATA_DIR/db.sqlite" AUDIT_ACTION="${1:-read}" bun -e '
    import { openBunDb } from "./src/store/bun-db";
    const db = openBunDb(process.env.DB_FILE);
    try {
      const row = db.raw.prepare("SELECT count(*) AS n FROM audit WHERE action = ?").get(process.env.AUDIT_ACTION);
      console.log(Number(row.n));
    } finally {
      db.close();
    }
  '
}

run_sql() { # sql-file
  DB_FILE="$DATA_DIR/db.sqlite" SQL_FILE="$1" bun -e '
    import { openBunDb } from "./src/store/bun-db";
    import { readFileSync } from "node:fs";
    const db = openBunDb(process.env.DB_FILE);
    try {
      db.raw.run(readFileSync(process.env.SQL_FILE, "utf8"));
    } finally {
      db.close();
    }
  '
}

# --- GET / : 302 to /docs/, middleware headers (K2, K5, §8) --------------------
code=$(curl -s -o /dev/null -D /tmp/b2-root.hdr -w '%{http_code}' "$BASE/")
root_loc=$(hval /tmp/b2-root.hdr location)
root_cc=$(hval /tmp/b2-root.hdr cache-control | tr '[:upper:]' '[:lower:]')
root_csp=$(hval /tmp/b2-root.hdr content-security-policy)
root_ref=$(hval /tmp/b2-root.hdr referrer-policy)
if [ "$code" = 302 ] && [ "$root_loc" = /docs/ ] && [ "$root_cc" = "private, no-store" ] &&
  [ -n "$root_csp" ] && [ "$root_ref" = same-origin ]; then
  result root 0 "status=$code location=$root_loc cache_control='$root_cc' referrer_policy=$root_ref csp_bytes=${#root_csp}"
else
  result root 1 "status=$code location=${root_loc:-none} cache_control='${root_cc:-none}' referrer_policy=${root_ref:-none} csp_bytes=${#root_csp}"
  cat /tmp/b2-root.hdr
fi

# --- GET /docs/ : 200, the seeded page rendered, same headers -------------------
code=$(curl -s -o /tmp/b2-docs.html -D /tmp/b2-docs.hdr -w '%{http_code}' "$BASE/docs/")
docs_cc=$(hval /tmp/b2-docs.hdr cache-control)
docs_csp=$(hval /tmp/b2-docs.hdr content-security-policy)
docs_ref=$(hval /tmp/b2-docs.hdr referrer-policy)
docs_nosniff=$(hval /tmp/b2-docs.hdr x-content-type-options)
sentence='rendered through Starlight'
if [ "$code" = 200 ] && grep -q "$sentence" /tmp/b2-docs.html && grep -q 'sl-markdown-content' /tmp/b2-docs.html &&
  [ "$docs_cc" = "private, no-store" ] && [ "$docs_ref" = same-origin ] && [ "$docs_nosniff" = nosniff ] &&
  [ -n "$docs_csp" ] && [ "$root_csp" = "$docs_csp" ]; then
  result docs 0 "status=$code bytes=$(wc -c </tmp/b2-docs.html) cache_control='$docs_cc' csp_equals_root=true referrer_policy=$docs_ref x_content_type_options=$docs_nosniff"
else
  result docs 1 "status=$code bytes=$(wc -c </tmp/b2-docs.html) cache_control='${docs_cc:-none}' csp_equals_root=$([ "$root_csp" = "$docs_csp" ] && echo true || echo false) referrer_policy=${docs_ref:-none} x_content_type_options=${docs_nosniff:-none} sentence=$(grep -q "$sentence" /tmp/b2-docs.html && echo yes || echo no)"
  head -40 /tmp/b2-docs.hdr
fi

# --- K2: hidden level-2 page and a missing page are byte-identical --------------
identical() { # label hidden-url missing-url
  local label=$1 hidden=$2 missing=$3
  local ch cm
  ch=$(curl -s -o /tmp/b2-hidden.out -D /tmp/b2-hidden.hdr -w '%{http_code}' "$hidden")
  cm=$(curl -s -o /tmp/b2-missing.out -D /tmp/b2-missing.hdr -w '%{http_code}' "$missing")
  tr -d '\r' </tmp/b2-hidden.hdr | grep -vi '^date:' | sort >/tmp/b2-hidden.hdr.n
  tr -d '\r' </tmp/b2-missing.hdr | grep -vi '^date:' | sort >/tmp/b2-missing.hdr.n
  local body_same hdr_same
  body_same=$(cmp -s /tmp/b2-hidden.out /tmp/b2-missing.out && echo true || echo false)
  hdr_same=$(cmp -s /tmp/b2-hidden.hdr.n /tmp/b2-missing.hdr.n && echo true || echo false)
  if [ "$ch" = 404 ] && [ "$cm" = 404 ] && [ "$body_same" = true ] && [ "$hdr_same" = true ]; then
    result "$label" 0 "status=$ch body_bytes=$(wc -c </tmp/b2-hidden.out) body_identical=$body_same headers_identical=$hdr_same"
  else
    result "$label" 1 "hidden_status=$ch missing_status=$cm body_identical=$body_same headers_identical=$hdr_same"
    diff /tmp/b2-hidden.hdr.n /tmp/b2-missing.hdr.n | head -10
    diff /tmp/b2-hidden.out /tmp/b2-missing.out | head -5
  fi
}

identical k2-page-hidden-vs-missing "$BASE/docs/internal" "$BASE/docs/nothing-here"
identical k2-api-hidden-vs-missing "$BASE/_strata/api/pages/internal" "$BASE/_strata/api/pages/nothing-here"

# --- HEAD hidden-vs-missing on the HTML page (shape of smoke.sh:93-99) ----------
head_page() { curl -sI "$1" | tr -d '\r' | grep -vi '^date:' | sort; }
hidden_head=$(head_page "$BASE/docs/internal")
missing_head=$(head_page "$BASE/docs/nothing-here")
hidden_head_status=$(curl -s -o /dev/null -w '%{http_code}' -I "$BASE/docs/internal")
missing_head_status=$(curl -s -o /dev/null -w '%{http_code}' -I "$BASE/docs/nothing-here")
head_body=$(curl -s -I -o /dev/null -w '%{size_download}' "$BASE/docs/internal")
if [ "$hidden_head_status" = 404 ] && [ "$missing_head_status" = 404 ] &&
  [ -n "$hidden_head" ] && [ "$hidden_head" = "$missing_head" ] &&
  echo "$hidden_head" | grep -q '^HTTP/' && [ "$head_body" = 0 ]; then
  result head-page-hidden-vs-missing 0 "hidden_status=$hidden_head_status missing_status=$missing_head_status headers_identical=true body_bytes=$head_body"
else
  result head-page-hidden-vs-missing 1 "hidden_status=$hidden_head_status missing_status=$missing_head_status body_bytes=$head_body"
  diff <(echo "$hidden_head") <(echo "$missing_head") | head -10
fi

# --- HEAD /_astro/<asset>: 200, no body, immutable; GET equals dist/client -----
head_code=$(curl -s -I -o /tmp/b2-asset.hdr -w '%{http_code}' "$BASE$ASSET")
head_body=$(curl -s -I -o /dev/null -w '%{size_download}' "$BASE$ASSET")
head_cc=$(hval /tmp/b2-asset.hdr cache-control)
head_ct=$(hval /tmp/b2-asset.hdr content-type)
if [ "$head_code" = 200 ] && [ "$head_body" = 0 ] && [ "$head_cc" = "public, max-age=31536000, immutable" ] && [ -n "$head_ct" ]; then
  result asset-head 0 "status=$head_code body_bytes=$head_body cache_control='$head_cc' content_type=$head_ct asset=$ASSET"
else
  result asset-head 1 "status=$head_code body_bytes=$head_body cache_control='${head_cc:-none}' content_type=${head_ct:-none} asset=$ASSET"
  cat /tmp/b2-asset.hdr
fi
get_code=$(curl -s -o /tmp/b2-asset.get -w '%{http_code}' "$BASE$ASSET")
if [ "$get_code" = 200 ] && cmp -s /tmp/b2-asset.get "$CLIENT_DIR$ASSET"; then
  result asset-get 0 "status=$get_code bytes=$(wc -c </tmp/b2-asset.get) equals_dist_client=true"
else
  result asset-get 1 "status=$get_code bytes=$(wc -c </tmp/b2-asset.get) equals_dist_client=$(cmp -s /tmp/b2-asset.get "$CLIENT_DIR$ASSET" && echo true || echo false)"
fi

# --- K4: _headers rules reach /_astro/*, and _headers itself is never served ---
expected_csp=$(grep -i '^[[:space:]]*content-security-policy:' "$HEADERS_FILE" | head -1 | sed 's/^[^:]*: *//' | tr -d '\r')
expected_nosniff=$(grep -i '^[[:space:]]*x-content-type-options:' "$HEADERS_FILE" | head -1 | sed 's/^[^:]*: *//' | tr -d '\r')
expected_ref=$(grep -i '^[[:space:]]*referrer-policy:' "$HEADERS_FILE" | head -1 | sed 's/^[^:]*: *//' | tr -d '\r')
asset_csp=$(hval /tmp/b2-asset.hdr content-security-policy)
asset_nosniff=$(hval /tmp/b2-asset.hdr x-content-type-options)
asset_ref=$(hval /tmp/b2-asset.hdr referrer-policy)
if [ -n "$expected_csp" ] && [ "$asset_csp" = "$expected_csp" ] &&
  [ "$asset_nosniff" = "$expected_nosniff" ] && [ "$asset_ref" = "$expected_ref" ]; then
  result k4-asset-headers 0 "csp_bytes=${#asset_csp} x_content_type_options=$asset_nosniff referrer_policy=$asset_ref equals_public_headers=true"
else
  result k4-asset-headers 1 "csp=$([ "$asset_csp" = "$expected_csp" ] && echo ok || echo missing) x_content_type_options=${asset_nosniff:-none} referrer_policy=${asset_ref:-none} expected_nosniff=${expected_nosniff:-none} expected_referrer=${expected_ref:-none}"
  cat /tmp/b2-asset.hdr
fi

headers_code=$(curl -s -o /tmp/b2-headers.out -w '%{http_code}' "$BASE/_headers")
if [ "$headers_code" = 404 ] && grep -q 'This page could not be found' /tmp/b2-headers.out &&
  ! grep -q '/_astro/\*' /tmp/b2-headers.out; then
  result k21-headers-not-served 0 "status=$headers_code bytes=$(wc -c </tmp/b2-headers.out) served_as_asset=false"
else
  result k21-headers-not-served 1 "status=$headers_code bytes=$(wc -c </tmp/b2-headers.out)"
  head -c 160 /tmp/b2-headers.out
fi

# --- GET /_strata/login : 302 to the configured issuer, PKCE + tx cookie --------
code=$(curl -s -o /dev/null -D /tmp/b2-login.hdr -w '%{http_code}' "$BASE/_strata/login")
login_loc=$(hval /tmp/b2-login.hdr location)
login_cookie=$(hval /tmp/b2-login.hdr set-cookie)
case "$login_loc" in
  "$ISSUER"*) prefix_ok=yes ;;
  *) prefix_ok=no ;;
esac
if [ "$code" = 302 ] && [ "$prefix_ok" = yes ] && printf '%s' "$login_loc" | grep -q "client_id=$CLIENT_ID" &&
  printf '%s' "$login_loc" | grep -q 'code_challenge_method=S256' &&
  printf '%s' "$login_loc" | grep -q 'redirect_uri=' && printf '%s' "$login_cookie" | grep -q '__Host-strata-tx='; then
  result login 0 "status=$code location_prefix_ok=$prefix_ok issuer_prefix_ok=$prefix_ok location_bytes=${#login_loc} tx_cookie=true"
else
  result login 1 "status=$code location='${login_loc:0:120}' issuer_prefix_ok=$prefix_ok tx_cookie=$(printf '%s' "$login_cookie" | grep -q '__Host-strata-tx=' && echo true || echo false)"
  cat /tmp/b2-login.hdr
fi

# --- A file on disk that is not in the asset manifest reaches app.render --------
# The planted marker must not appear in the 404 body: a served copy would carry it.
code=$(curl -s -o /tmp/b2-nonmanifest.out -w '%{http_code}' "$BASE/not-in-manifest.txt")
if [ "$code" = 404 ] && grep -q 'This page could not be found' /tmp/b2-nonmanifest.out &&
  ! grep -q "$STRAY_MARKER" /tmp/b2-nonmanifest.out; then
  result non-manifest 0 "status=$code rendered_by=app_render file_bytes_served=false marker_absent=true body_bytes=$(wc -c </tmp/b2-nonmanifest.out)"
else
  result non-manifest 1 "status=$code body='$(head -c 120 /tmp/b2-nonmanifest.out)'"
fi

# --- K12: the read audit row is visible immediately after the response ----------
before=$(audit_count) || { before=''; result "count-k12-row-before-capture" 1 "the count command failed"; }
require_count k12-row-before "$before"
code=$(curl -s -o /tmp/b2-secret.html -H "Cookie: __Host-strata=$COOKIE" -w '%{http_code}' "$BASE/docs/top-secret")
after=$(audit_count) || { after=''; result "count-k12-row-after-capture" 1 "the count command failed"; }
require_count k12-row-after "$after"
if count_ok "$before" && count_ok "$after"; then delta=$((after - before)); else delta=na; fi
if [ "$code" = 200 ] && grep -q 'Level 4 body' /tmp/b2-secret.html && [ "$delta" = 1 ]; then
  result k12-read-audit-row 0 "status=$code audit_delta=$delta (row visible immediately after the response)"
else
  result k12-read-audit-row 1 "status=$code audit_before=$before audit_after=$after delta=$delta"
fi

# --- K12: a failing audit trigger refuses the top-level read (inline await) -----
before_fail=$(audit_count) || { before_fail=''; result "count-k12-fail-before-capture" 1 "the count command failed"; }
require_count k12-fail-before "$before_fail"
cat >"$SQL_DIR/fail-audit.sql" <<'SQL' || { result k12-audit-fails-closed 1 "the trigger statement could not be written"; exit 1; }
CREATE TRIGGER b2_fail_audit BEFORE INSERT ON audit
BEGIN
  SELECT RAISE(ABORT, 'b2 audit failure');
END;
SQL
# Dropped on any exit too: an interruption between here and the drop must not
# strand the fixture store with every audited read and write failing.
printf 'DROP TRIGGER IF EXISTS b2_fail_audit;\n' >"$DROP_SQL" || { result k12-audit-fails-closed 1 "the drop statement could not be written; the trigger was not installed"; exit 1; }
run_sql "$SQL_DIR/fail-audit.sql" || { result k12-audit-fails-closed 1 "the failing audit trigger could not be installed"; exit 1; }
fail_code=$(curl -s -o /tmp/b2-auditfail.out -D /tmp/b2-auditfail.hdr -H "Cookie: __Host-strata=$COOKIE" -w '%{http_code}' "$BASE/docs/top-secret")
fail_cc=$(hval /tmp/b2-auditfail.hdr cache-control)
run_sql "$DROP_SQL" || { result k12-audit-fails-closed 1 "the failing audit trigger could not be dropped"; exit 1; }
after_drop=$(audit_count) || { after_drop=''; result "count-k12-fail-after-capture" 1 "the count command failed"; }
require_count k12-fail-after "$after_drop"
recover_code=$(curl -s -o /tmp/b2-recover.html -H "Cookie: __Host-strata=$COOKIE" -w '%{http_code}' "$BASE/docs/top-secret")
after_recover=$(audit_count) || { after_recover=''; result "count-k12-recover-after-capture" 1 "the count command failed"; }
require_count k12-recover-after "$after_recover"
if count_ok "$after_drop"; then expected_recover=$((after_drop + 1)); else expected_recover=na; fi
refused_bytes=$(wc -c </tmp/b2-auditfail.out | tr -d ' ')
refused_body=no
grep -q 'This page could not be found' /tmp/b2-auditfail.out && refused_body=yes
leaked=no
grep -q 'Level 4 body' /tmp/b2-auditfail.out && leaked=yes
if [ "$fail_code" = 404 ] && [ "$leaked" = no ] && [ "$refused_bytes" = 0 ] && [ "$fail_cc" = "private, no-store" ] &&
  count_ok "$before_fail" && count_ok "$after_drop" && count_ok "$after_recover" &&
  [ "$after_drop" = "$before_fail" ] && [ "$recover_code" = 200 ] &&
  grep -q 'Level 4 body' /tmp/b2-recover.html && [ "$after_recover" = "$expected_recover" ]; then
  result k12-audit-fails-closed 0 "audit_insert_failure_status=$fail_code (404; cache_control='$fail_cc') refused_body_bytes=$refused_bytes refused_cache_control='$fail_cc' body_404=$refused_body leaked=$leaked recovered_status=$recover_code rows_before=$before_fail rows_after=$after_recover"
else
  result k12-audit-fails-closed 1 "audit_insert_failure_status=$fail_code refused_body_bytes=$refused_bytes refused_cache_control='${fail_cc:-none}' body_404=$refused_body leaked=$leaked rows_before_fail=$before_fail rows_after_fail=$after_drop recovered_status=$recover_code rows_after_recover=$after_recover"
  head -c 200 /tmp/b2-auditfail.out
fi

# --- cleared reader sees the level-2 page --------------------------------------
hidden_with_cookie=$(curl -s -o /tmp/b2-internal.html -H "Cookie: __Host-strata=$COOKIE" -w '%{http_code}' "$BASE/docs/internal")
if [ "$hidden_with_cookie" = 200 ] && grep -q 'Hidden at level 2' /tmp/b2-internal.html; then
  result cleared-reader-level2 0 "status=$hidden_with_cookie body_has_level2_page=true"
else
  result cleared-reader-level2 1 "status=$hidden_with_cookie"
fi

# --- K5: no cached copy survives a level change (the Worker smoke's flip) --------
# /internal is seeded at level 2. Lowered to 1 it is public; raised back it must
# be hidden at once — a copy cached anywhere on the Bun side would answer 200.
# The raise exists before the lower, and runs on any exit: an interruption after
# the lower must not leave the seeded page public in a reused fixture.
printf 'UPDATE revisions SET level = 2 WHERE page_id = (SELECT id FROM pages WHERE path = %s);\n' "'/internal'" >"$RAISE_SQL" || { result k5-level-raise-hides 1 "the raise statement could not be written; the level was not lowered"; exit 1; }
printf 'UPDATE revisions SET level = 1 WHERE page_id = (SELECT id FROM pages WHERE path = %s);\n' "'/internal'" >"$SQL_DIR/lower.sql" || { result k5-level-raise-hides 1 "the lower statement could not be written"; exit 1; }
run_sql "$SQL_DIR/lower.sql" || { result k5-level-raise-hides 1 "the level could not be lowered"; exit 1; }
lowered=$(curl -s -o /tmp/b2-lowered.html -w '%{http_code}' "$BASE/docs/internal")
run_sql "$RAISE_SQL" || { result k5-level-raise-hides 1 "the level could not be raised back"; exit 1; }
raised=$(curl -s -o /tmp/b2-raised.html -w '%{http_code}' "$BASE/docs/internal")
if [ "$lowered" = 200 ] && grep -q 'Hidden at level 2' /tmp/b2-lowered.html && [ "$raised" = 404 ] && ! grep -q 'Hidden at level 2' /tmp/b2-raised.html; then
  result k5-level-raise-hides 0 "lowered_status=$lowered raised_status=$raised (no cached copy; the page is back at its seeded level)"
else
  result k5-level-raise-hides 1 "lowered_status=$lowered raised_status=$raised"
fi

# --- K10/K13: attachments over HTTP --------------------------------------------
expected_bytes=$(wc -c <"$DATA_DIR/attachment-body.txt" | tr -d ' ')
file_code=$(curl -s -D /tmp/b2-file.hdr -o /tmp/b2-file.body -w '%{http_code}' "$BASE/_strata/files/$PUBLIC_ATTACHMENT")
file_ct=$(hval /tmp/b2-file.hdr content-type)
file_cd=$(hval /tmp/b2-file.hdr content-disposition)
file_csp=$(hval /tmp/b2-file.hdr content-security-policy)
file_nosniff=$(hval /tmp/b2-file.hdr x-content-type-options)
file_cc=$(hval /tmp/b2-file.hdr cache-control)
inline_ok=no
case "$file_cd" in inline\;*) inline_ok=yes ;; esac
if [ "$file_code" = 200 ] && [ "$file_ct" = image/png ] && [ "$inline_ok" = yes ] &&
  [ "$file_csp" = "sandbox; default-src 'none'" ] && [ "$file_nosniff" = nosniff ] &&
  [ "$file_cc" = "private, no-store" ] && cmp -s /tmp/b2-file.body "$DATA_DIR/attachment-body.txt"; then
  result k10-file-get 0 "status=$file_code content_type=$file_ct disposition='$file_cd' csp='$file_csp' nosniff=$file_nosniff bytes=$(wc -c </tmp/b2-file.body)"
else
  result k10-file-get 1 "status=$file_code content_type=${file_ct:-none} disposition='${file_cd:-none}' csp='${file_csp:-none}' nosniff=${file_nosniff:-none} body_matches=$(cmp -s /tmp/b2-file.body "$DATA_DIR/attachment-body.txt" && echo yes || echo no)"
  cat /tmp/b2-file.hdr
fi

file_head_code=$(curl -s -I -o /tmp/b2-file-head.hdr -w '%{http_code}' "$BASE/_strata/files/$PUBLIC_ATTACHMENT")
file_head_size=$(curl -s -I -o /dev/null -w '%{size_download}' "$BASE/_strata/files/$PUBLIC_ATTACHMENT")
file_head_ct=$(hval /tmp/b2-file-head.hdr content-type)
file_head_len=$(hval /tmp/b2-file-head.hdr content-length)
file_head_cd=$(hval /tmp/b2-file-head.hdr content-disposition)
file_head_inline=no
case "$file_head_cd" in inline\;*) file_head_inline=yes ;; esac
if [ "$file_head_code" = 200 ] && [ "$file_head_size" = 0 ] && [ "$file_head_ct" = image/png ] &&
  [ "$file_head_len" = "$expected_bytes" ] && [ "$file_head_inline" = yes ]; then
  result k10-file-head 0 "status=$file_head_code body_bytes=$file_head_size content_type=$file_head_ct content_length=$file_head_len disposition_inline=$file_head_inline"
else
  result k10-file-head 1 "status=$file_head_code body_bytes=$file_head_size content_type=${file_head_ct:-none} content_length=${file_head_len:-none} expected_length=$expected_bytes disposition_inline=$file_head_inline"
  cat /tmp/b2-file-head.hdr
fi

identical k13-file-hidden-vs-missing "$BASE/_strata/files/$HIDDEN_ATTACHMENT" "$BASE/_strata/files/999999"

# --- F1: the Markdown twin and llms.txt (O16; K2, K3, K5, K12, K7, K4) --------
# The twin is the page's stored Markdown at `/docs/<path>.md`, exactly as hidden
# as its HTML: anonymous `/docs/internal.md` is the one 404, byte-identical to a
# missing twin; the cleared reader sees it with its frontmatter. The HTML page
# advertises it with `Link: rel="alternate"` and keeps the fixed CSP (K4).
identical f1-twin-hidden-vs-missing "$BASE/docs/internal.md" "$BASE/docs/nothing-here.md"

curl -s -o /tmp/b2-twin-missing.out "$BASE/docs/nothing-here.md"
anon_twin=$(curl -s -o /tmp/b2-twin-anon.out -w '%{http_code}' "$BASE/docs/internal.md")
cleared_twin=$(curl -s -o /tmp/b2-twin-cleared.md -H "Cookie: __Host-strata=$COOKIE" -w '%{http_code}' "$BASE/docs/internal.md")
if [ "$anon_twin" = 404 ] && cmp -s /tmp/b2-twin-anon.out /tmp/b2-twin-missing.out &&
  [ "$cleared_twin" = 200 ] && grep -q 'Hidden at level 2' /tmp/b2-twin-cleared.md; then
  result f1-twin-level-404 0 "anonymous_status=$anon_twin matches_missing=true cleared_status=$cleared_twin body_has_level2=true"
else
  result f1-twin-level-404 1 "anonymous_status=$anon_twin matches_missing=$(cmp -s /tmp/b2-twin-anon.out /tmp/b2-twin-missing.out && echo true || echo false) cleared_status=$cleared_twin"
fi

twin_code=$(curl -s -o /tmp/b2-twin.md -D /tmp/b2-twin.hdr -H "Cookie: __Host-strata=$COOKIE" -w '%{http_code}' "$BASE/docs/internal.md")
twin_ct=$(hval /tmp/b2-twin.hdr content-type)
twin_cc=$(hval /tmp/b2-twin.hdr cache-control | tr '[:upper:]' '[:lower:]')
llms_code=$(curl -s -o /tmp/b2-llms.txt -D /tmp/b2-llms.hdr -w '%{http_code}' "$BASE/llms.txt")
llms_ct=$(hval /tmp/b2-llms.hdr content-type)
llms_cc=$(hval /tmp/b2-llms.hdr cache-control | tr '[:upper:]' '[:lower:]')
curl -s -D /tmp/b2-html.hdr -o /dev/null -H "Cookie: __Host-strata=$COOKIE" "$BASE/docs/internal"
html_link=$(hval /tmp/b2-html.hdr link)
html_csp=$(hval /tmp/b2-html.hdr content-security-policy)
curl -s -D /tmp/b2-missing.hdr -o /dev/null "$BASE/docs/nothing-here"
missing_csp=$(hval /tmp/b2-missing.hdr content-security-policy)
curl -s -D /tmp/b2-docs-bare.hdr -o /dev/null "$BASE/docs"
bare_link=$(hval /tmp/b2-docs-bare.hdr link)
if [ "$twin_code" = 200 ] && [ "$twin_ct" = "text/markdown; charset=utf-8" ] && [ "$twin_cc" = "private, no-store" ] &&
  grep -q '^title: "Internal notes"$' /tmp/b2-twin.md && grep -q '^url: http' /tmp/b2-twin.md &&
  grep -q '^level: 2$' /tmp/b2-twin.md && grep -q 'Hidden at level 2' /tmp/b2-twin.md &&
  [ "$llms_code" = 200 ] && [ "$llms_cc" = "private, no-store" ] && [ -n "$llms_ct" ] &&
  printf '%s' "$html_link" | grep -qF '</docs/internal.md>; rel="alternate"; type="text/markdown"' &&
  printf '%s' "$bare_link" | grep -qF '</docs/.md>; rel="alternate"; type="text/markdown"' &&
  [ -n "$html_csp" ] && [ "$html_csp" = "$missing_csp" ]; then
  result f1-twin-headers 0 "twin_status=$twin_code twin_content_type='$twin_ct' twin_cache_control='$twin_cc' llms_status=$llms_code llms_cache_control='$llms_cc' html_link_alternate=true bare_link_alternate=true csp_unchanged=true"
else
  result f1-twin-headers 1 "twin_status=$twin_code twin_content_type='${twin_ct:-none}' twin_cache_control='${twin_cc:-none}' llms_status=$llms_code llms_cache_control='${llms_cc:-none}' html_link='${html_link:-none}' bare_link='$(printf '%s' "${bare_link:-none}" | tr ' ' '_')' csp_unchanged=$([ "$html_csp" = "$missing_csp" ] && echo true || echo false)"
  head -20 /tmp/b2-twin.hdr
fi

anon_llms=$(curl -s "$BASE/llms.txt")
cleared_llms=$(curl -s -H "Cookie: __Host-strata=$COOKIE" "$BASE/llms.txt")
if printf '%s' "$anon_llms" | grep -qF '/docs/.md' &&
  ! printf '%s' "$anon_llms" | grep -qF '/docs/internal.md' &&
  ! printf '%s' "$anon_llms" | grep -qF 'Internal' &&
  ! printf '%s' "$anon_llms" | grep -qF 'Top secret' &&
  printf '%s' "$cleared_llms" | grep -qF '/docs/internal.md' &&
  printf '%s' "$cleared_llms" | grep -qF '/docs/top-secret.md'; then
  result f1-llms-reader-filtered 0 "anonymous_links_public=true anonymous_hidden_absent=true cleared_links_level2_and_level4=true"
else
  result f1-llms-reader-filtered 1 "anonymous='$(printf '%s' "$anon_llms" | tr '\n' '|')' cleared='$(printf '%s' "$cleared_llms" | tr '\n' '|')'"
fi

# K7/P4 (middleware layer, `bearerScope`): an Authorization header outside
# `/_strata/api/` is ignored, so the twin sees the anonymous reader; the route's
# own coercion is the vitest case f1-twin-bearer-anonymous. The bearer string is
# a throwaway constant, not a credential.
bearer_code=$(curl -s -o /tmp/b2-twin-bearer.out -w '%{http_code}' -H 'Authorization: Bearer b2-throwaway-bearer' "$BASE/docs/internal.md")
cookie_twin_code=$(curl -s -o /dev/null -H "Cookie: __Host-strata=$COOKIE" -w '%{http_code}' "$BASE/docs/internal.md")
if [ "$bearer_code" = 404 ] && cmp -s /tmp/b2-twin-bearer.out /tmp/b2-twin-missing.out && [ "$cookie_twin_code" = 200 ]; then
  result f1-twin-bearer-ignored 0 "bearer_status=$bearer_code matches_missing=true cookie_status=$cookie_twin_code"
else
  result f1-twin-bearer-ignored 1 "bearer_status=$bearer_code matches_missing=$(cmp -s /tmp/b2-twin-bearer.out /tmp/b2-twin-missing.out && echo true || echo false) cookie_status=$cookie_twin_code"
fi

# K12: the twin's read row and `llms_view` are written inline before the
# response, and a failing audit trigger refuses the twin, as it refuses the page.
reads_before=$(audit_count read) || { reads_before=''; result "count-f1-twin-read-before" 1 "the count command failed"; }
views_before=$(audit_count llms_view) || { views_before=''; result "count-f1-llms-view-before" 1 "the count command failed"; }
require_count f1-twin-read-before "$reads_before"
require_count f1-llms-view-before "$views_before"
twin_audit_code=$(curl -s -o /tmp/b2-twin-audit.md -H "Cookie: __Host-strata=$COOKIE" -w '%{http_code}' "$BASE/docs/top-secret.md")
llms_audit_code=$(curl -s -o /dev/null -H "Cookie: __Host-strata=$COOKIE" -w '%{http_code}' "$BASE/llms.txt")
reads_after=$(audit_count read) || { reads_after=''; result "count-f1-twin-read-after" 1 "the count command failed"; }
views_after=$(audit_count llms_view) || { views_after=''; result "count-f1-llms-view-after" 1 "the count command failed"; }
require_count f1-twin-read-after "$reads_after"
require_count f1-llms-view-after "$views_after"
cat >"$SQL_DIR/f1-fail-audit.sql" <<'SQL' || { result f1-twin-audit-fail-closed 1 "the trigger statement could not be written"; exit 1; }
CREATE TRIGGER b2_fail_audit BEFORE INSERT ON audit
BEGIN
  SELECT RAISE(ABORT, 'b2 audit failure');
END;
SQL
run_sql "$SQL_DIR/f1-fail-audit.sql" || { result f1-twin-audit-fail-closed 1 "the failing audit trigger could not be installed"; exit 1; }
twin_fail_code=$(curl -s -o /tmp/b2-twin-fail.out -D /tmp/b2-twin-fail.hdr -H "Cookie: __Host-strata=$COOKIE" -w '%{http_code}' "$BASE/docs/top-secret.md")
twin_fail_cc=$(hval /tmp/b2-twin-fail.hdr cache-control)
llms_fail_code=$(curl -s -o /tmp/b2-llms-fail.out -w '%{http_code}' -H "Cookie: __Host-strata=$COOKIE" "$BASE/llms.txt")
run_sql "$DROP_SQL" || { result f1-twin-audit-fail-closed 1 "the failing audit trigger could not be dropped"; exit 1; }
twin_fail_bytes=$(wc -c </tmp/b2-twin-fail.out | tr -d ' ')
twin_leaked=no
grep -q 'Level 4 body' /tmp/b2-twin-fail.out && twin_leaked=yes
llms_leaked=no
grep -qF '/docs/' /tmp/b2-llms-fail.out && llms_leaked=yes
if count_ok "$reads_before" && count_ok "$views_before" && count_ok "$reads_after" && count_ok "$views_after" &&
  [ "$twin_audit_code" = 200 ] && [ "$reads_after" = "$((reads_before + 1))" ] &&
  [ "$llms_audit_code" = 200 ] && [ "$views_after" = "$((views_before + 1))" ] &&
  [ "$twin_fail_code" = 404 ] && [ "$twin_fail_bytes" = 0 ] && [ "$twin_fail_cc" = "private, no-store" ] &&
  [ "$twin_leaked" = no ] && [ "$llms_fail_code" != 200 ] && [ "$llms_leaked" = no ]; then
  result f1-twin-audit-fail-closed 0 "twin_status=$twin_audit_code read_rows=$reads_before->$reads_after llms_status=$llms_audit_code llms_view_rows=$views_before->$views_after refused_status=$twin_fail_code refused_body_bytes=$twin_fail_bytes refused_cache_control='$twin_fail_cc' llms_refused_status=$llms_fail_code"
else
  result f1-twin-audit-fail-closed 1 "twin_status=$twin_audit_code read_rows=$reads_before->$reads_after llms_status=$llms_audit_code llms_view_rows=$views_before->$views_after refused_status=$twin_fail_code refused_body_bytes=$twin_fail_bytes refused_cache_control='${twin_fail_cc:-none}' leaked=$twin_leaked llms_refused_status=$llms_fail_code llms_leaked=$llms_leaked"
  head -20 /tmp/b2-twin-fail.hdr
fi

exit $fail
