#!/usr/bin/env bash
# R3 — the two-site acceptance rehearsal on Bun (design v0.8 §3.2, §11 R3;
# RESEARCH-05 acceptance; K2 across sites, K16). Two sites are provisioned into
# one scratch root by the control procedure; site A's cookie, agent JWT and
# operator token are presented to site B and to the control plane; a swapped
# env file and an unknown Host are refused; the receipt, logs and scratch are
# grepped for the canary site operator token (the env files are its designed
# 0600 home and are checked for mode/content instead).
#
# Environment: R3_DATA (control/sites root), R3_IDP_URL (the fake provider),
# R3_CONTROL_ENTRY (built control entry), STRATA_REGISTRY_KEY, STRATA_BEARER_KEYS,
# optional R3_PROBE_LOG (this script's captured output).
set -uo pipefail

R3_DATA=${R3_DATA:?R3_DATA}
R3_IDP_URL=${R3_IDP_URL:?R3_IDP_URL}
R3_CONTROL_ENTRY=${R3_CONTROL_ENTRY:-/tmp/control-build/entry.mjs}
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
}
trap cleanup EXIT

start_site() { # name dir port log -> pid (stdout)
  STRATA_DATA_DIR="$2" HOST=127.0.0.1 PORT="$3" bun "$SITE_ENTRY" >"$4" 2>&1 &
  echo $!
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
PID_A=$(start_site a "$R3_SITE_A_DIR" 4611 /tmp/r3-site-a.log)
PID_B=$(start_site b "$R3_SITE_B_DIR" 4612 /tmp/r3-site-b.log)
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
import_a=$(curl -s -o /tmp/r3-import-a.json -w '%{http_code}' -X POST \
  -H 'Host: a.example.test' -H "Authorization: Bearer $TOKEN_A" -H 'content-type: application/json' \
  --data '[{"path":"/a-internal","title":"A internal","level":2,"body_md":"a hidden body"}]' \
  "$BASE_A/_strata/admin/import" 2>/dev/null || echo 000)
import_b=$(curl -s -o /tmp/r3-import-b.json -w '%{http_code}' -X POST \
  -H 'Host: b.example.test' -H "Authorization: Bearer $TOKEN_B" -H 'content-type: application/json' \
  --data '[{"path":"/b-internal","title":"B internal","level":2,"body_md":"b hidden body"}]' \
  "$BASE_B/_strata/admin/import" 2>/dev/null || echo 000)

# Positive reads first: each site's own cookie reads its own level-2 page.
pos_a=$(curl -s -o /tmp/r3-a-page.html -w '%{http_code}' -H 'Host: a.example.test' \
  -H "Cookie: __Host-strata=$COOKIE_A" "$BASE_A/docs/a-internal" 2>/dev/null || echo 000)
pos_b=$(curl -s -o /tmp/r3-b-page.html -w '%{http_code}' -H 'Host: b.example.test' \
  -H "Cookie: __Host-strata=$COOKIE_B" "$BASE_B/docs/b-internal" 2>/dev/null || echo 000)

# K2 across sites: A's cookie at B is anonymous — the same 404 bytes as no cookie.
anon_b=$(curl -s -o /tmp/r3-b-anon.html -w '%{http_code}' -H 'Host: b.example.test' \
  "$BASE_B/docs/b-internal" 2>/dev/null || echo 000)
a_cookie_b=$(curl -s -o /tmp/r3-b-a-cookie.html -w '%{http_code}' -H 'Host: b.example.test' \
  -H "Cookie: __Host-strata=$COOKIE_A" "$BASE_B/docs/b-internal" 2>/dev/null || echo 000)
same_bytes=no
cmp -s /tmp/r3-b-anon.html /tmp/r3-b-a-cookie.html && same_bytes=yes
if [ "$pos_b" = 200 ] && [ "$anon_b" = 404 ] && [ "$a_cookie_b" = 404 ] && [ "$same_bytes" = yes ]; then
  result r3-two-sites-cookie-anonymous 0 "positive_b=$pos_b anon_b=$anon_b a_cookie_b=$a_cookie_b same_bytes=$same_bytes boot_b=$boot_b"
else
  result r3-two-sites-cookie-anonymous 1 "positive_b=$pos_b anon_b=$anon_b a_cookie_b=$a_cookie_b same_bytes=$same_bytes boot_b=$boot_b"
fi

# A's operator token at B's admin route is the one 404; B's own token answers 200.
op_a_at_b=$(curl -s -o /tmp/r3-op-a.html -w '%{http_code}' -H 'Host: b.example.test' \
  -H "Authorization: Bearer $TOKEN_A" "$BASE_B/_strata/admin/sync-sources" 2>/dev/null || echo 000)
op_b_at_b=$(curl -s -o /tmp/r3-op-b.json -w '%{http_code}' -H 'Host: b.example.test' \
  -H "Authorization: Bearer $TOKEN_B" "$BASE_B/_strata/admin/sync-sources" 2>/dev/null || echo 000)
if [ "$op_a_at_b" = 404 ] && [ "$op_b_at_b" = 200 ]; then
  result r3-two-sites-operator-404 0 "a_at_b=$op_a_at_b b_at_b=$op_b_at_b"
else
  result r3-two-sites-operator-404 1 "a_at_b=$op_a_at_b b_at_b=$op_b_at_b"
fi

# A's agent JWT: positive at A's API, anonymous (404) at B's site API, and 401
# at the control plane's bearer gate (K7).
agent_token=$(curl -s "$R3_IDP_URL/mint-agent?aud=proj-a&client_id=agent-a&sub=agent-a-user" 2>/dev/null |
  sed -n 's/.*"token":"\([^"]*\)".*/\1/p')
agent_at_a=$(curl -s -o /dev/null -w '%{http_code}' -H 'Host: a.example.test' \
  -H "Authorization: Bearer $agent_token" "$BASE_A/_strata/api/pages/a-internal" 2>/dev/null || echo 000)
agent_at_b_site=$(curl -s -o /dev/null -w '%{http_code}' -H 'Host: b.example.test' \
  -H "Authorization: Bearer $agent_token" "$BASE_B/_strata/api/pages/b-internal" 2>/dev/null || echo 000)
agent_at_mcp=$(curl -s -o /dev/null -w '%{http_code}' -X POST \
  -H "Authorization: Bearer $agent_token" "$BASE_C/_strata/mcp" 2>/dev/null || echo 000)
if [ "$agent_at_a" = 200 ] && [ "$agent_at_b_site" = 404 ] && [ "$agent_at_mcp" = 401 ]; then
  result r3-two-sites-agent-401 0 "a_api=$agent_at_a b_site_api=$agent_at_b_site control_mcp=$agent_at_mcp"
else
  result r3-two-sites-agent-401 1 "a_api=$agent_at_a b_site_api=$agent_at_b_site control_mcp=$agent_at_mcp"
fi

# Unknown Host refused at B (200 with B's own Host).
unknown_host=$(curl -s -o /tmp/r3-unknown-host.html -w '%{http_code}' -H 'Host: unknown.example.test' \
  "$BASE_B/docs/b-internal" 2>/dev/null || echo 000)
if [ "$unknown_host" = 404 ] && [ "$pos_b" = 200 ]; then
  result r3-unknown-host-refused 0 "unknown=$unknown_host known=$pos_b"
else
  result r3-unknown-host-refused 1 "unknown=$unknown_host known=$pos_b"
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

# K16: the canary site operator token is in neither receipt, log nor scratch
# except its designed 0600 env home.
DB_FILE="$R3_DATA/registry.db" OUT_FILE="$R3_DATA/registry-rows.txt" bun -e '
  import { closeBunDb, openBunDb } from "./src/store/bun-db";
  import { writeFileSync } from "node:fs";
  const db = openBunDb(process.env.DB_FILE);
  try {
    const sites = await db.prepare("SELECT slug, name, domain, runtime, target, db_ref, files_ref, oidc_issuer, oidc_client_ref, operator_token_sha256, provisioned_at FROM sites ORDER BY id").all();
    const audits = await db.prepare("SELECT action, status, detail_json FROM registry_audit ORDER BY id").all();
    const secrets = await db.prepare("SELECT kind, name, ciphertext FROM secrets ORDER BY id").all();
    writeFileSync(process.env.OUT_FILE, JSON.stringify({ sites: sites.results, audits: audits.results, secrets: secrets.results }, null, 2) + "\n");
  } finally {
    closeBunDb(db);
  }
' >/tmp/r3-inspect.log 2>&1
inspect_rc=$?

env_ok=no
if [ -n "$TOKEN_A" ] && [ -n "$TOKEN_B" ] && [ "$TOKEN_A" != "$TOKEN_B" ] &&
  [ "$(stat -c %a "$ENV_A")" = 600 ] && [ "$(stat -c %a "$ENV_B")" = 600 ] &&
  grep -qF -e "OPERATOR_TOKEN=$TOKEN_A" "$ENV_A" &&
  grep -qF -e "OPERATOR_TOKEN=$TOKEN_B" "$ENV_B"; then
  env_ok=yes
fi

leak=no
hit=""
for file in "$R3_DATA/receipt.json" "$R3_DATA/registry-rows.txt" \
  /tmp/r3-provision.log /tmp/r3-site-a.log /tmp/r3-site-b.log \
  /tmp/r3-control.log /tmp/r3-idp.log /tmp/r3-probes.log "$R3_PROBE_LOG"; do
  [ -n "$file" ] && [ -f "$file" ] || continue
  if grep -aFq -e "$TOKEN_A" "$file" || grep -aFq -e "$TOKEN_B" "$file"; then
    leak=yes
    hit="$hit $file"
  fi
done
if [ -d "$R3_DATA" ]; then
  while IFS= read -r -d '' f; do
    if grep -aFq -e "$TOKEN_A" "$f" || grep -aFq -e "$TOKEN_B" "$f"; then
      leak=yes
      hit="$hit $f"
    fi
  done < <(find "$R3_DATA" -type f ! -name env -print0)
fi
if [ "$env_ok" = yes ] && [ "$inspect_rc" = 0 ] && [ "$leak" = no ] && [ -n "$TOKEN_A" ]; then
  result r3-receipt-no-secret 0 "env_files=0600 canary_bytes=${#TOKEN_A} receipt_logs_scratch_clean=yes"
else
  result r3-receipt-no-secret 1 "env_ok=$env_ok inspect_rc=$inspect_rc leak=$leak hit=${hit:-none}"
fi

exit "$fail"
