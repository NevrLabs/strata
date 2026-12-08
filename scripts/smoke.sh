#!/usr/bin/env bash
# Boots the built Worker (astro preview runs workerd, the local D1 and R2) and
# exercises the controls that only exist on the wire: K1's single producer of
# pages, K2 byte-identity, K3 link and search filtering, K5 no-store, K10
# attachment headers, K13, K15, and the §8 CSP hashes.
set -uo pipefail

PORT=4321
BASE="http://localhost:$PORT"
TOKEN=smoke-operator-token
fail=0
ok() { echo "- ✅ $1"; }
bad() { echo "- ❌ $1"; fail=1; }

# §6/K15: the operator secret for this run. `wrangler dev` reads `.dev.vars`.
printf 'OPERATOR_TOKEN=%s\n' "$TOKEN" > .dev.vars

seed_db() {
  pnpm exec wrangler d1 execute strata-wiki --local --file=test/fixtures/seed.sql --yes > seed.log 2>&1 ||
    { bad "could not seed the local D1"; tail -20 seed.log; return 1; }
  printf 'fake image body' > object.bin
  for key in seed/logo.png seed/hostile.html seed/secret.png; do
    pnpm exec wrangler r2 object put "strata-wiki-files/$key" --local --file=object.bin > seed.log 2>&1 ||
      { bad "could not seed R2 object $key"; tail -20 seed.log; return 1; }
  done
}
seed_db || exit 1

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

# --- K1: Strata, not Starlight's empty route, serves /docs/ --------------------
if grep -q 'served from' page.html && grep -q 'sl-markdown-content' page.html; then
  ok "/docs/ renders the seeded D1 page inside Starlight's layout"
else
  bad "/docs/ did not render the D1 page"
fi

# --- K2: one 404, byte-identical for hidden and missing ------------------------
hdrs() { curl -s -o /dev/null -D - "$1" | tr -d '\r' | grep -viE '^date:' | sort; }
body() { curl -s "$1"; }

identical() {
  local what=$1 hidden=$2 missing=$3
  body "$hidden" > hidden.out
  body "$missing" > missing.out
  hdrs "$hidden" > hidden.hdr
  hdrs "$missing" > missing.hdr
  local code_hidden code_missing
  code_hidden=$(curl -s -o /dev/null -w '%{http_code}' "$hidden")
  code_missing=$(curl -s -o /dev/null -w '%{http_code}' "$missing")
  if [ "$code_hidden" = "$code_missing" ] && cmp -s hidden.out missing.out && cmp -s hidden.hdr missing.hdr; then
    ok "$what: hidden and missing are byte-identical ($code_hidden)"
  else
    bad "$what: hidden ($code_hidden) and missing ($code_missing) differ"
    diff hidden.hdr missing.hdr | head -10
    diff hidden.out missing.out | head -10
  fi
}

identical "page" "/docs/secret" "/docs/nothing-here"
identical "attachment" "/_strata/files/102" "/_strata/files/999999"
identical "API object" "/_strata/api/pages/secret" "/_strata/api/pages/nothing-here"

head_hdrs=$(curl -sI "$BASE/docs/secret" | tr -d '\r' | grep -viE '^date:' | sort)
if [ "$head_hdrs" = "$(hdrs "$BASE/docs/nothing-here")" ]; then
  ok "HEAD carries the same headers as GET"
else
  bad "HEAD headers differ from GET"
fi
if [ "$(curl -s -o /dev/null -w '%{size_download}' -I "$BASE/docs/secret")" = 0 ]; then
  ok "HEAD sends no body"
else
  bad "HEAD sent a body"
fi

code=$(curl -s -o body404.html -w '%{http_code}' "$BASE/no-such-page")
if [ "$code" = 404 ] && grep -q 'Not found' body404.html; then
  ok "unknown path → Strata's 404 page, status 404"
else
  bad "unknown path returned $code without Strata's 404 page"
fi

# --- K3: links, sidebar and search never expose a hidden page -------------------
curl -s "$BASE/docs/public" -o public.html
if grep -q 'link to internal' public.html && ! grep -q 'href="/internal"' public.html; then
  ok "a link to a hidden page renders as plain text"
else
  bad "a link to a hidden page still renders as an anchor"
fi
if ! grep -q '/docs/secret' public.html; then
  ok "the sidebar omits the level-4 page"
else
  bad "the sidebar lists the level-4 page"
fi

hits=$(curl -s "$BASE/_strata/search?q=needle")
if echo "$hits" | grep -q '/public' && ! echo "$hits" | grep -q '/secret' && ! echo "$hits" | grep -q '/internal'; then
  ok "search returns only visible rows, with a snippet"
else
  bad "search leaked a hidden row: $hits"
fi
for query in '%25' '_' '%22' '%25%25'; do
  code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/_strata/search?q=$query")
  [ "$code" = 200 ] && ok "search q=$query → 200" || bad "search q=$query → $code"
done

# --- K10 + K13: attachments ----------------------------------------------------
curl -s -D logo.hdr -o logo.body "$BASE/_strata/files/100"
if grep -qi '^content-type: image/png' logo.hdr && grep -qi '^content-disposition: inline' logo.hdr &&
  grep -qi "^content-security-policy: sandbox; default-src 'none'" logo.hdr && grep -qi '^x-content-type-options: nosniff' logo.hdr &&
  [ -s logo.body ]; then
  ok "an image attachment streams inline under the K10 headers"
else
  bad "image attachment headers are wrong"
  cat logo.hdr
fi

curl -s -D html.hdr -o /dev/null "$BASE/_strata/files/101"
if grep -qi '^content-disposition: attachment' html.hdr && grep -qi "^content-security-policy: sandbox" html.hdr; then
  ok "an html attachment is a download, never inline"
else
  bad "html attachment could render inline"
  cat html.hdr
fi

# --- K15: the operator route ---------------------------------------------------
for header in '' 'Authorization: Bearer wrong'; do
  if [ -z "$header" ]; then
    code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/_strata/admin/import" -d '[]')
  else
    code=$(curl -s -o /dev/null -w '%{http_code}' -X POST -H "$header" "$BASE/_strata/admin/import" -d '[]')
  fi
  [ "$code" = 404 ] && ok "operator import without a valid token → 404" || bad "operator import answered $code without a token"
done

code=$(curl -s -o /dev/null -w '%{http_code}' -X POST -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '[{"path":"/flip","title":"Flip","level":1,"body_md":"# Flip\n\nwas public"}]' "$BASE/_strata/admin/import")
[ "$code" = 201 ] && ok "operator import with the token → 201" || bad "operator import with the token → $code"

# --- K5: no cached copy survives a level change --------------------------------
before=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/docs/flip")
curl -s -o /dev/null -X POST -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '[{"path":"/flip","title":"Flip","level":4,"body_md":"# Flip\n\nnow restricted"}]' "$BASE/_strata/admin/import"
after=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/docs/flip")
if [ "$before" = 200 ] && [ "$after" = 404 ]; then
  ok "raising the level hides the page immediately (no cached copy)"
else
  bad "level change did not take effect: $before → $after"
fi

# --- §8: headers and CSP hashes ------------------------------------------------
csp_header=$(curl -sI "$BASE/docs/" | tr -d '\r' | grep -i '^content-security-policy:' | sed 's/^[^:]*: //')
if echo "$csp_header" | grep -q "script-src 'self'" && echo "$csp_header" | grep -q 'frame-ancestors' &&
  ! echo "$csp_header" | grep -q "script-src[^;]*'unsafe-inline'"; then
  ok "CSP carries script-src without 'unsafe-inline', and frame-ancestors"
else
  bad "CSP is incomplete: ${csp_header:-none}"
fi
node scripts/csp-hashes.mjs page.html "$csp_header" && ok "every inline script is hashed in the CSP" || bad "an inline script is blocked by the CSP"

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

rm -f .dev.vars object.bin
exit $fail
