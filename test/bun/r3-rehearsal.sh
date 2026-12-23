#!/usr/bin/env bash
# R3 — the two-site acceptance rehearsal on Bun (design v0.8 §3.2, §11 R3;
# RESEARCH-05 acceptance; K2 across sites, K16). Two sites are provisioned into
# one scratch root by the control procedure; site A's cookie, agent JWT and
# operator token are presented to site B and to the control plane; a swapped
# env file, a provisioned site without STRATA_EXPECTED_HOST and an unknown Host
# are refused; the receipt, logs and scratch are scanned for either canary site
# operator token (the two env files are its designed 0600 homes and are checked
# for mode/content instead).
#
# H4: tokens go to curl in a config on stdin (`-K -`) and to grep as patterns on
# stdin (`-f -`); every completed capture is scanned, only the two intended env
# files are exempt by exact path, and a missing or unreadable capture fails
# closed. The summary names files and match counts only, never a line.
#
# Environment: R3_DATA (control/sites root), R3_IDP_URL (the fake provider),
# R3_CONTROL_ENTRY (built control entry), R3_INSPECT_ENTRY (built ledger entry),
# STRATA_REGISTRY_KEY, STRATA_BEARER_KEYS, optional R3_PROBE_LOG (this script's
# captured output). The site and control processes are stopped and waited for
# before any log is scanned (H4), and the probe log is scanned last.
set -uo pipefail

R3_DATA=${R3_DATA:?R3_DATA}
R3_IDP_URL=${R3_IDP_URL:?R3_IDP_URL}
R3_CONTROL_ENTRY=${R3_CONTROL_ENTRY:-/tmp/control-build/entry.mjs}
R3_INSPECT_ENTRY=${R3_INSPECT_ENTRY:?R3_INSPECT_ENTRY}
SITE_ENTRY=${SITE_ENTRY:-dist/server/entry.mjs}
STRATA_REGISTRY_KEY=${STRATA_REGISTRY_KEY:?STRATA_REGISTRY_KEY}
STRATA_BEARER_KEYS=${STRATA_BEARER_KEYS:?STRATA_BEARER_KEYS}
REG_KEY=$STRATA_REGISTRY_KEY
BEARER_KEYS=$STRATA_BEARER_KEYS
unset STRATA_REGISTRY_KEY STRATA_BEARER_KEYS
R3_PROBE_LOG=${R3_PROBE_LOG:-}

fail=0
result() {
  local label=$1 rc=$2
  shift 2
  echo "R3_RESULT label=$label rc=$rc $*"
  [ "$rc" = 0 ] || fail=1
}

source "$R3_DATA/sites.env"
ENV_A="$R3_DATA/sites/$R3_SITE_A_ID/env"
ENV_B="$R3_DATA/sites/$R3_SITE_B_ID/env"
COOKIE_A=$(cat "$R3_DATA/cookie-a.txt")
COOKIE_B=$(cat "$R3_DATA/cookie-b.txt")
TOKEN_A=$(sed -n 's/^OPERATOR_TOKEN=//p' "$ENV_A" | head -1)
TOKEN_B=$(sed -n 's/^OPERATOR_TOKEN=//p' "$ENV_B" | head -1)

# The two curl config writers: the credential is on stdin, never a command line.
bearer_cfg() { printf 'header = "%s %s"\n' 'Authorization: Bearer' "$1"; }
cookie_cfg() { printf 'header = "%s: %s=%s"\n' 'Cookie' '__Host-strata' "$1"; }

TOKEN_FILE=$(mktemp /tmp/r3-canary.XXXXXX)
chmod 600 "$TOKEN_FILE"
if [ -n "$TOKEN_A" ] && [ -n "$TOKEN_B" ]; then
  printf '%s\n%s\n' "$TOKEN_A" "$TOKEN_B" > "$TOKEN_FILE"
fi

PID_A=""
PID_B=""
PID_C=""
cleanup() {
  for pid in "$PID_A" "$PID_B" "$PID_C"; do
    [ -n "$pid" ] || continue
    kill -TERM "$pid" 2>/dev/null || true
  done
  for pid in "$PID_A" "$PID_B" "$PID_C"; do
    [ -n "$pid" ] || continue
    wait "$pid" 2>/dev/null || true
  done
  if [ -e "$ENV_B.keep" ]; then
    rm -f "$ENV_B"
    mv "$ENV_B.keep" "$ENV_B"
  fi
  rm -f "$TOKEN_FILE"
}
trap cleanup EXIT

start_site() { # name dir port log -> sets SITE_PID in the parent shell (no subshell, so `wait` owns it)
  STRATA_DATA_DIR="$2" HOST=127.0.0.1 PORT="$3" bun "$SITE_ENTRY" >"$4" 2>&1 &
  SITE_PID=$!
}
wait_http() { # url host -> status once 200
  local url=$1 host=$2 code=000 _
  for _ in $(seq 1 200); do
    code=$(curl -s -o /dev/null -w '%{http_code}' -H "Host: $host" "$url" 2>/dev/null || true)
    [ "$code" = 200 ] && { echo "$code"; return 0; }
    sleep 0.05
  done
  echo "$code"
}

cd "${R3_WORKDIR:-$PWD}" || exit 1
SITE_PID=""
start_site a "$R3_SITE_A_DIR" 4611 /tmp/r3-site-a.log
PID_A=$SITE_PID
start_site b "$R3_SITE_B_DIR" 4612 /tmp/r3-site-b.log
PID_B=$SITE_PID
boot_a=$(wait_http "http://127.0.0.1:4611/docs/" a.example.test)
boot_b=$(wait_http "http://127.0.0.1:4612/docs/" b.example.test)

STRATA_DATA_DIR="$R3_DATA" HOST=127.0.0.1 PORT=4604 \
  STRATA_PUBLIC_ORIGIN=https://r3-control.example.test \
  OIDC_ISSUER="$R3_IDP_URL" OIDC_CLIENT_ID=r3-control-client \
  OIDC_CLIENT_SECRET=r3-control-client-secret-0123456789 \
  OIDC_PROJECT_ID=r3-control-project \
  SESSION_SECRET=r3-control-session-secret-0123456789abcdef \
  STRATA_REGISTRY_KEY="$REG_KEY" \
  STRATA_BEARER_KEYS="$BEARER_KEYS" \
  STRATA_OPERATORS="op-seed-1,op-seed-2" \
  bun "$R3_CONTROL_ENTRY" >/tmp/r3-control.log 2>&1 &
PID_C=$!
boot_c=000
for _ in $(seq 1 200); do
  boot_c=$(curl -s -o /dev/null -w '%{http_code}' -X POST http://127.0.0.1:4604/_strata/mcp 2>/dev/null || true)
  [ "$boot_c" = 401 ] && break
  sleep 0.05
done

BASE_A=http://127.0.0.1:4611
BASE_B=http://127.0.0.1:4612
BASE_C=http://127.0.0.1:4604

# Seed one level-2 page in each site through its own admin import route.
import_a=$(bearer_cfg "$TOKEN_A" | curl -s -K - -o /tmp/r3-import-a.json -w '%{http_code}' -X POST \
  -H 'Host: a.example.test' -H 'content-type: application/json' \
  --data '[{"path":"/a-internal","title":"A internal","level":2,"body_md":"a hidden body"}]' \
  "$BASE_A/_strata/admin/import" 2>/dev/null || echo 000)
import_b=$(bearer_cfg "$TOKEN_B" | curl -s -K - -o /tmp/r3-import-b.json -w '%{http_code}' -X POST \
  -H 'Host: b.example.test' -H 'content-type: application/json' \
  --data '[{"path":"/b-internal","title":"B internal","level":2,"body_md":"b hidden body"}]' \
  "$BASE_B/_strata/admin/import" 2>/dev/null || echo 000)

# H3: positive reads first — each site's own cookie reads its own level-2 page.
# The label requires both positives before any negative means anything.
pos_a=$(cookie_cfg "$COOKIE_A" | curl -s -K - -o /tmp/r3-a-page.html -w '%{http_code}' \
  -H 'Host: a.example.test' "$BASE_A/docs/a-internal" 2>/dev/null || echo 000)
pos_b=$(cookie_cfg "$COOKIE_B" | curl -s -K - -o /tmp/r3-b-page.html -w '%{http_code}' \
  -H 'Host: b.example.test' "$BASE_B/docs/b-internal" 2>/dev/null || echo 000)

# K2 across sites: A's cookie at B is anonymous — the same 404 bytes as no cookie.
anon_b=$(curl -s -o /tmp/r3-b-anon.html -w '%{http_code}' -H 'Host: b.example.test' \
  "$BASE_B/docs/b-internal" 2>/dev/null || echo 000)
a_cookie_b=$(cookie_cfg "$COOKIE_A" | curl -s -K - -o /tmp/r3-b-a-cookie.html -w '%{http_code}' \
  -H 'Host: b.example.test' "$BASE_B/docs/b-internal" 2>/dev/null || echo 000)
same_bytes=no
cmp -s /tmp/r3-b-anon.html /tmp/r3-b-a-cookie.html && same_bytes=yes
if [ "$pos_a" = 200 ] && [ "$pos_b" = 200 ] && [ "$anon_b" = 404 ] && [ "$a_cookie_b" = 404 ] && [ "$same_bytes" = yes ]; then
  result r3-two-sites-cookie-anonymous 0 "positive_a=$pos_a positive_b=$pos_b anon_b=$anon_b a_cookie_b=$a_cookie_b same_bytes=$same_bytes boot_b=$boot_b"
else
  result r3-two-sites-cookie-anonymous 1 "positive_a=$pos_a positive_b=$pos_b anon_b=$anon_b a_cookie_b=$a_cookie_b same_bytes=$same_bytes boot_b=$boot_b"
fi

# A's operator token at B's admin route is the one 404; B's own token answers 200.
op_a_at_b=$(bearer_cfg "$TOKEN_A" | curl -s -K - -o /tmp/r3-op-a.html -w '%{http_code}' \
  -H 'Host: b.example.test' "$BASE_B/_strata/admin/sync-sources" 2>/dev/null || echo 000)
op_b_at_b=$(bearer_cfg "$TOKEN_B" | curl -s -K - -o /tmp/r3-op-b.json -w '%{http_code}' \
  -H 'Host: b.example.test' "$BASE_B/_strata/admin/sync-sources" 2>/dev/null || echo 000)
if [ "$op_a_at_b" = 404 ] && [ "$op_b_at_b" = 200 ]; then
  result r3-two-sites-operator-404 0 "a_at_b=$op_a_at_b b_at_b=$op_b_at_b"
else
  result r3-two-sites-operator-404 1 "a_at_b=$op_a_at_b b_at_b=$op_b_at_b"
fi

# A's agent JWT: positive at A's API, anonymous (404) at B's site API, and 401
# at the control plane's bearer gate (K7).
agent_token=$(curl -s "$R3_IDP_URL/mint-agent?aud=proj-a&client_id=agent-a&sub=agent-a-user" 2>/dev/null |
  sed -n 's/.*"token":"\([^"]*\)".*/\1/p')
agent_at_a=$(bearer_cfg "$agent_token" | curl -s -K - -o /dev/null -w '%{http_code}' \
  -H 'Host: a.example.test' "$BASE_A/_strata/api/pages/a-internal" 2>/dev/null || echo 000)
agent_at_b_site=$(bearer_cfg "$agent_token" | curl -s -K - -o /dev/null -w '%{http_code}' \
  -H 'Host: b.example.test' "$BASE_B/_strata/api/pages/b-internal" 2>/dev/null || echo 000)
agent_at_mcp=$(bearer_cfg "$agent_token" | curl -s -K - -o /dev/null -w '%{http_code}' -X POST \
  "$BASE_C/_strata/mcp" 2>/dev/null || echo 000)
if [ "$agent_at_a" = 200 ] && [ "$agent_at_b_site" = 404 ] && [ "$agent_at_mcp" = 401 ]; then
  result r3-two-sites-agent-401 0 "a_api=$agent_at_a b_site_api=$agent_at_b_site control_mcp=$agent_at_mcp"
else
  result r3-two-sites-agent-401 1 "a_api=$agent_at_a b_site_api=$agent_at_b_site control_mcp=$agent_at_mcp"
fi

# B2: an unknown Host is never dispatched the requested path — it answers one
# fixed miss (`/404` through the same renderer, anonymous), byte-identical to
# the known miss for the same site. Probes cover a public page (`/docs/`), a
# teaser page on site A (`/docs/a-internal`) and HEAD.
miss_b=$(curl -s -D /tmp/r3-b-miss.hdr -o /tmp/r3-b-miss.html \
  -w '%{http_code}' -H 'Host: b.example.test' "$BASE_B/404" 2>/dev/null || echo 000)
miss_a=$(curl -s -D /tmp/r3-miss-a.hdr -o /tmp/r3-miss-a.html \
  -w '%{http_code}' -H 'Host: a.example.test' "$BASE_A/404" 2>/dev/null || echo 000)
unknown_host=$(cookie_cfg "$COOKIE_B" | curl -s -K - -D /tmp/r3-unknown-host.hdr \
  -o /tmp/r3-unknown-host.html -w '%{http_code}' -H 'Host: unknown.example.test' \
  "$BASE_B/docs/b-internal" 2>/dev/null || echo 000)
unknown_docs=$(curl -s -D /tmp/r3-unknown-docs.hdr -o /tmp/r3-unknown-docs.html \
  -w '%{http_code}' -H 'Host: unknown.example.test' "$BASE_B/docs/" 2>/dev/null || echo 000)
unknown_teaser=$(curl -s -D /tmp/r3-unknown-teaser.hdr -o /tmp/r3-unknown-teaser.html \
  -w '%{http_code}' -H 'Host: unknown.example.test' "$BASE_A/docs/a-internal" 2>/dev/null || echo 000)
unknown_head=$(curl -s -I -o /dev/null -w '%{http_code}' -H 'Host: unknown.example.test' \
  "$BASE_B/docs/" 2>/dev/null || echo 000)
same_miss_bytes=no
cmp -s /tmp/r3-unknown-host.html /tmp/r3-b-miss.html && same_miss_bytes=yes
docs_same=no
cmp -s /tmp/r3-unknown-docs.html /tmp/r3-b-miss.html && docs_same=yes
teaser_same=no
cmp -s /tmp/r3-unknown-teaser.html /tmp/r3-miss-a.html && teaser_same=yes
normalize_hdr() { tr -d '\r' < "$1" | grep -viE '^(date|connection|keep-alive):' | sort; }
same_headers=no
if cmp -s <(normalize_hdr /tmp/r3-b-miss.hdr) <(normalize_hdr /tmp/r3-unknown-host.hdr); then
  same_headers=yes
fi
if [ "$pos_b" = 200 ] && [ "$miss_b" = 404 ] && [ "$unknown_host" = 404 ] && [ "$unknown_host" = "$miss_b" ] &&
  [ "$same_miss_bytes" = yes ] && [ "$same_headers" = yes ] &&
  [ "$unknown_docs" = 404 ] && [ "$docs_same" = yes ] &&
  [ "$unknown_teaser" = 404 ] && [ "$teaser_same" = yes ] && [ "$unknown_head" = 404 ]; then
  result r3-unknown-host-refused 0 "unknown=$unknown_host known=$pos_b miss=$miss_b same_bytes=$same_miss_bytes same_headers=$same_headers unknown_docs=$unknown_docs unknown_teaser=$unknown_teaser docs_same=$docs_same teaser_same=$teaser_same unknown_head=$unknown_head"
else
  result r3-unknown-host-refused 1 "unknown=$unknown_host known=$pos_b miss=$miss_b same_bytes=$same_miss_bytes same_headers=$same_headers unknown_docs=$unknown_docs unknown_teaser=$unknown_teaser docs_same=$docs_same teaser_same=$teaser_same unknown_head=$unknown_head"
fi

# A swapped env file (A's env copied into B's site tree) is refused at boot.
kill -TERM "$PID_B" 2>/dev/null || true
wait "$PID_B" 2>/dev/null || true
PID_B=""
mv "$ENV_B" "$ENV_B.keep"
cp -p "$ENV_A" "$ENV_B"
timeout 8 env STRATA_DATA_DIR="$R3_SITE_B_DIR" HOST=127.0.0.1 PORT=4612 \
  bun "$SITE_ENTRY" >/tmp/r3-swapped-env.log 2>&1
swap_rc=$?
rm -f "$ENV_B"
mv "$ENV_B.keep" "$ENV_B"
swap_ok=no
if [ "$swap_rc" != 0 ] && [ "$swap_rc" != 124 ] && grep -q 'belongs to site' /tmp/r3-swapped-env.log; then
  swap_ok=yes
fi
if [ "$swap_ok" = yes ]; then
  result r3-swapped-env-refused 0 "rc=$swap_rc refused=yes"
else
  result r3-swapped-env-refused 1 "rc=$swap_rc refused=$swap_ok log=$(head -2 /tmp/r3-swapped-env.log | tr '\n' ' ')"
fi

# H2: a provisioned site (env file present) without STRATA_EXPECTED_HOST
# refuses to boot. The copied tree lives outside R3_DATA and is removed after.
NOHOST_ROOT=/tmp/r3-boot-nohost
rm -rf "$NOHOST_ROOT"
mkdir -p "$NOHOST_ROOT/$R3_SITE_B_ID"
chmod 700 "$NOHOST_ROOT" "$NOHOST_ROOT/$R3_SITE_B_ID"
grep -v '^STRATA_EXPECTED_HOST=' "$ENV_B" > "$NOHOST_ROOT/$R3_SITE_B_ID/env"
chmod 600 "$NOHOST_ROOT/$R3_SITE_B_ID/env"
timeout 8 env STRATA_DATA_DIR="$NOHOST_ROOT/$R3_SITE_B_ID" HOST=127.0.0.1 PORT=4612 \
  bun "$SITE_ENTRY" >/tmp/r3-boot-nohost.log 2>&1
nohost_rc=$?
rm -rf "$NOHOST_ROOT"
nohost_named=no
grep -q 'STRATA_EXPECTED_HOST' /tmp/r3-boot-nohost.log && nohost_named=yes
if [ "$nohost_rc" != 0 ] && [ "$nohost_rc" != 124 ] && [ "$nohost_named" = yes ]; then
  result r3-boot-requires-host 0 "rc=$nohost_rc named=$nohost_named"
else
  result r3-boot-requires-host 1 "rc=$nohost_rc named=$nohost_named"
fi

# H4: stop the site and control processes and wait for their exit before any
# log is scanned — a line written after the scan would escape it.
for pid in "$PID_A" "$PID_C"; do
  [ -n "$pid" ] || continue
  kill -TERM "$pid" 2>/dev/null || true
done
for pid in "$PID_A" "$PID_C"; do
  [ -n "$pid" ] || continue
  wait "$pid" 2>/dev/null || true
done
PID_A=""
PID_C=""

# K16: the registry dump through the store's test support (no inline SQL). The
# built entry: the store's registry modules import `cloudflare:workers`, which
# only the bundled build resolves.
DB_FILE="$R3_DATA/registry.db" OUT_FILE="$R3_DATA/registry-rows.txt" \
  bun "$R3_INSPECT_ENTRY" >/tmp/r3-inspect.log 2>&1
inspect_rc=$?

env_ok=no
has_token_line() { # file token -> 0 when OPERATOR_TOKEN=<token> is an exact line
  grep -qxF -f - "$1" <<EOF
OPERATOR_TOKEN=$2
EOF
}
if [ -n "$TOKEN_A" ] && [ -n "$TOKEN_B" ] && [ "$TOKEN_A" != "$TOKEN_B" ] &&
  [ "$(stat -c %a "$ENV_A")" = 600 ] && [ "$(stat -c %a "$ENV_B")" = 600 ] &&
  has_token_line "$ENV_A" "$TOKEN_A" && has_token_line "$ENV_B" "$TOKEN_B"; then
  env_ok=yes
fi

# H4: every completed capture is scanned; only the two intended env files are
# exempt by exact path; a missing or unreadable capture fails closed.
scan_leak=no
scan_hit=""
scan_errors=""
scan_file() {
  local file=$1 count rc
  if [ ! -f "$file" ] || [ ! -r "$file" ]; then
    scan_errors="$scan_errors ${file}:missing"
    return
  fi
  count=$(grep -acF -f - -- "$file" < "$TOKEN_FILE")
  rc=$?
  if [ "$rc" -gt 1 ]; then
    scan_errors="$scan_errors ${file}:unreadable"
    return
  fi
  if [ "${count:-0}" -gt 0 ]; then
    scan_leak=yes
    scan_hit="$scan_hit ${file}:${count}"
  fi
}
for file in \
  /tmp/r3-import-a.json /tmp/r3-import-b.json \
  /tmp/r3-a-page.html /tmp/r3-b-page.html \
  /tmp/r3-b-anon.html /tmp/r3-b-a-cookie.html \
  /tmp/r3-b-miss.html /tmp/r3-b-miss.hdr \
  /tmp/r3-miss-a.html /tmp/r3-miss-a.hdr \
  /tmp/r3-unknown-host.html /tmp/r3-unknown-host.hdr \
  /tmp/r3-unknown-docs.html /tmp/r3-unknown-docs.hdr \
  /tmp/r3-unknown-teaser.html /tmp/r3-unknown-teaser.hdr \
  /tmp/r3-op-a.html /tmp/r3-op-b.json \
  /tmp/r3-provision.log /tmp/r3-site-a.log /tmp/r3-site-b.log \
  /tmp/r3-control.log /tmp/r3-idp.log /tmp/r3-inspect.log \
  /tmp/r3-swapped-env.log /tmp/r3-boot-nohost.log; do
  scan_file "$file"
done
if [ -d "$R3_DATA" ]; then
  while IFS= read -r -d '' f; do
    if [ "$f" = "$ENV_A" ] || [ "$f" = "$ENV_B" ]; then continue; fi
    scan_file "$f"
  done < <(find "$R3_DATA" -type f -print0)
else
  scan_errors="$scan_errors ${R3_DATA}:missing"
fi
# The script's own capture is scanned last, and only when the caller supplied it.
if [ -n "$R3_PROBE_LOG" ]; then
  scan_file "$R3_PROBE_LOG"
fi

# H4: a failed inspection reports the error class only, never a log line.
inspect_err=none
if [ "$inspect_rc" != 0 ]; then
  inspect_err=$(grep -m1 -oE '"error": "[A-Za-z]+"' "$R3_DATA/registry-rows.txt" 2>/dev/null |
    cut -d'"' -f4 || true)
  inspect_err=${inspect_err:-unknown}
fi
if [ "$env_ok" = yes ] && [ "$inspect_rc" = 0 ] && [ "$scan_leak" = no ] &&
  [ -z "$scan_errors" ] && [ -n "$TOKEN_A" ]; then
  result r3-receipt-no-secret 0 "env_files=0600 scans=all clean=yes"
else
  result r3-receipt-no-secret 1 "env_ok=$env_ok inspect_rc=$inspect_rc inspect_err=$inspect_err leak=$scan_leak hit=${scan_hit:-none} scan_errors=${scan_errors:-none}"
fi

exit "$fail"
