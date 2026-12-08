#!/usr/bin/env bash
# Boots the built Worker (astro preview runs workerd) and checks that Strata,
# not Starlight's empty [...slug] route, serves the pages.
set -uo pipefail

PORT=4321
BASE="http://localhost:$PORT"
fail=0
ok() { echo "- ✅ $1"; }
bad() { echo "- ❌ $1"; fail=1; }

pnpm exec astro preview --port "$PORT" > preview.log 2>&1 &
SERVER=$!
trap 'kill "$SERVER" 2>/dev/null' EXIT

for _ in $(seq 1 60); do
  curl -fsS "$BASE/docs/" -o page.html && break
  sleep 1
done

if [ ! -s page.html ]; then
  bad "/docs/ never answered"
  tail -30 preview.log
  exit 1
fi

if grep -q 'served from' page.html && grep -q 'sl-markdown-content' page.html; then
  ok "/docs/ renders the seeded D1 page inside Starlight's layout"
else
  bad "/docs/ did not render the D1 page"
fi

code=$(curl -s -o body404.html -w '%{http_code}' "$BASE/no-such-page")
if [ "$code" = 404 ] && grep -q 'Not found' body404.html; then
  ok "unknown path → Strata's 404 page, status 404"
else
  bad "unknown path returned $code without Strata's 404 page"
fi

code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/docs/no-such-page")
if [ "$code" = 404 ]; then
  ok "missing /docs path → 404"
else
  bad "missing /docs path returned $code"
fi

if [ "$(curl -s "$BASE/_strata/search")" = '[]' ]; then
  ok "/_strata/search answers []"
else
  bad "/_strata/search did not answer []"
fi

csp=$(curl -sI "$BASE/docs/" | grep -i '^content-security-policy:')
if echo "$csp" | grep -q "script-src 'self'" && echo "$csp" | grep -q 'frame-ancestors'; then
  ok "CSP header carries script-src and frame-ancestors"
else
  bad "CSP header is incomplete: ${csp:-none}"
fi

if grep -q 'starlight-theme' page.html; then
  ok "Starlight's inline theme script is rendered"
else
  bad "Starlight's theme script is missing from the page"
fi

if curl -sI "$BASE/docs/" | grep -qi 'cache-control:.*no-store'; then
  ok "HTML is private, no-store"
else
  bad "HTML is not private, no-store"
fi

exit $fail
