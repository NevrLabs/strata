#!/usr/bin/env bash
# Boots the built Worker (astro preview runs workerd, the local D1 and R2) and
# exercises the controls that only exist on the wire: K1's single producer of
# pages, K2 byte-identity, K3 link and search filtering, K5 no-store, K10
# attachment headers, K13, K15, and the §8 CSP hashes.
set -uo pipefail

PORT=4321
BASE="http://localhost:$PORT"
fail=0
ok() { echo "- ✅ $1"; }
bad() { echo "- ❌ $1"; fail=1; }

seed_db() {
  pnpm exec wrangler d1 execute strata-wiki --local --file=test/fixtures/seed.sql --yes > seed.log 2>&1 ||
    { bad "could not seed the local D1"; tail -20 seed.log; return 1; }
  printf 'fake image body' > object.bin
  for key in seed/logo.png seed/hostile.html seed/secret.png; do
    pnpm exec wrangler r2 object put "strata-wiki-files/$key" --local --file=object.bin > seed.log 2>&1 ||
      { bad "could not seed R2 object $key"; tail -20 seed.log; return 1; }
  done
}
# The preview reads a throwaway secret from .dev.vars (never committed), and the
# trap below removes that file on exit. Refuse to run over a developer's own —
# before anything is seeded or written.
for file in .dev.vars dist/server/.dev.vars; do
  if [ -e "$file" ] || [ -L "$file" ]; then echo "smoke: refusing to overwrite $file" >&2; exit 1; fi
done

seed_db || exit 1

pnpm exec astro preview --port "$PORT" > preview.log 2>&1 &
SERVER=$!
trap 'kill "$SERVER" 2>/dev/null; kill "${SERVER2:-}" 2>/dev/null; rm -f .dev.vars dist/server/.dev.vars' EXIT

for _ in $(seq 1 60); do
  curl -fsS "$BASE/docs/" -o page.html && break
  sleep 1
done

if [ ! -s page.html ]; then
  bad "/docs/ never answered"
  tail -30 preview.log
  exit 1
fi

# --- §6: `/` is the plugin's redirect, not a page of the install --------------
# K2: one route answers `/` and it is the plugin's; K5: the response passes the
# registered middleware, so it carries the page's headers.
root_hdrs=$(curl -s -o /dev/null -D - "$BASE/" | tr -d '\r')
root_code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/")
[ "$root_code" = 302 ] && ok "/ answers 302 (K2)" || bad "/ answered $root_code"
root_location=$(printf '%s\n' "$root_hdrs" | grep -i '^location:' | sed 's/^[^:]*: *//')
[ "$root_location" = /docs/ ] && ok "/ redirects to /docs/" || bad "/ redirects to '${root_location:-nothing}'"
root_cache=$(printf '%s\n' "$root_hdrs" | grep -i '^cache-control:' | sed 's/^[^:]*: *//' | tr '[:upper:]' '[:lower:]')
[ "$root_cache" = "private, no-store" ] && ok "/ is private, no-store (K5)" || bad "/ Cache-Control is '${root_cache:-missing}'"
root_csp=$(printf '%s\n' "$root_hdrs" | grep -i '^content-security-policy:' | sed 's/^[^:]*: //')
page_csp=$(curl -sI "$BASE/docs/" | tr -d '\r' | grep -i '^content-security-policy:' | sed 's/^[^:]*: //')
if [ -n "$root_csp" ] && [ "$root_csp" = "$page_csp" ]; then
  ok "/ carries the CSP of /docs/"
else
  bad "/ CSP differs from /docs/: ${root_csp:-none}"
fi
root_referrer=$(printf '%s\n' "$root_hdrs" | grep -i '^referrer-policy:' | sed 's/^[^:]*: //')
[ "$root_referrer" = same-origin ] && ok "/ carries Referrer-Policy: same-origin" || bad "/ Referrer-Policy is '${root_referrer:-missing}'"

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
  local what=$1 hidden="$BASE$2" missing="$BASE$3"
  body "$hidden" > hidden.out
  body "$missing" > missing.out
  hdrs "$hidden" > hidden.hdr
  hdrs "$missing" > missing.hdr
  local code_hidden code_missing
  code_hidden=$(curl -s -o /dev/null -w '%{http_code}' "$hidden")
  code_missing=$(curl -s -o /dev/null -w '%{http_code}' "$missing")
  if [ "$code_hidden" = 404 ] && [ "$code_missing" = 404 ] && cmp -s hidden.out missing.out && cmp -s hidden.hdr missing.hdr; then
    ok "$what: hidden and missing are byte-identical (404, body and headers)"
  else
    bad "$what: hidden ($code_hidden) and missing ($code_missing) differ"
    diff hidden.hdr missing.hdr | head -10
    diff hidden.out missing.out | head -10
  fi
}

identical "page" "/docs/secret" "/docs/nothing-here"
identical "attachment" "/_strata/files/102" "/_strata/files/999999"
identical "API object" "/_strata/api/pages/secret" "/_strata/api/pages/nothing-here"

head_hdrs() { curl -sI "$1" | tr -d '\r' | grep -viE '^date:' | sort; }
hidden_head=$(head_hdrs "$BASE/docs/secret")
missing_head=$(head_hdrs "$BASE/docs/nothing-here")
if [ -n "$hidden_head" ] && [ "$hidden_head" = "$missing_head" ] && echo "$hidden_head" | grep -q '^HTTP/'; then
  ok "HEAD: hidden and missing answer with the same headers"
else
  bad "HEAD: hidden and missing headers differ"
  diff <(echo "$hidden_head") <(echo "$missing_head") | head -10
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
# A 404 served directly (no rewrite) must not reflect the requested path either (K2, R-P6 m1).
if grep -q 'href="/_strata/login"' body404.html && ! grep -q 'no-such-page' body404.html; then
  ok "the directly served 404 carries no next and does not name the requested path"
else
  bad "the directly served 404 carries a next, or names the requested path"
fi

# --- Handbook theme: the plugin's stylesheet, keycaps and fonts ship with the page ---
# The pair of keycaps the search button carries, joined with `+`, as rendered for one request.
keycaps() {
  node -e '
const fs = require("fs");
const html = fs.readFileSync(process.argv[1], "utf8");
const button = html.match(/<button[^>]*data-open-modal[\s\S]*?<\/button>/);
const caps = button ? [...button[0].matchAll(/<kbd\b[^>]*aria-hidden="true"[^>]*>([^<]*)<\/kbd>/g)].map((m) => m[1]) : [];
process.stdout.write(caps.join("+"));
' "$1"
}
MAC_UA='Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15'
caps=$(keycaps page.html)
if [ "$caps" = "Ctrl+K" ]; then
  ok "the search button carries exactly the Ctrl K keycaps (no platform hint)"
else
  bad "the search button's keycaps are '$caps', expected 'Ctrl+K'"
fi
curl -s -H 'Sec-CH-UA-Platform: "macOS"' "$BASE/docs/" -o page-mac.html
caps=$(keycaps page-mac.html)
if [ "$caps" = "⌘+K" ]; then
  ok "a macOS platform hint renders the ⌘ K keycaps"
else
  bad "with a macOS platform hint the keycaps are '$caps', expected '⌘+K'"
fi
curl -s -A "$MAC_UA" "$BASE/docs/" -o page-mac-ua.html
caps=$(keycaps page-mac-ua.html)
if [ "$caps" = "⌘+K" ]; then
  ok "a Mac user agent without a platform hint renders the ⌘ K keycaps"
else
  bad "with a Mac user agent the keycaps are '$caps', expected '⌘+K'"
fi

node -e '
const fs = require("fs");
const body = fs.readFileSync("body404.html", "utf8");
if (!/<a href="\/">Go home<\/a>/.test(body) || !/or use the search to find a page\./.test(body)) process.exit(1);
' && ok "the 404 offers a way out: a home link and the search hint" || bad "the 404 has no home link and search hint"

node -e '
const fs = require("fs");
const html = fs.readFileSync("page.html", "utf8");
const urls = [...html.matchAll(/<link\b[^>]*>/g)].map((m) => m[0])
  .filter((tag) => /rel="stylesheet"/.test(tag) && !/media="print"/.test(tag))
  .map((tag) => tag.match(/href="([^"]+)"/)?.[1]).filter(Boolean);
fs.writeFileSync("css-urls.txt", urls.join("\n") + "\n");
'
sheet=""
while IFS= read -r href; do
  [ -n "$href" ] || continue
  # Only a path on the preview is fetched: the page must not choose where this runner
  # sends requests. Appended to the base, `@host/x.css` is sent to `host` (curl reads
  # the base as userinfo), and `//host/x.css` is only a path — neither is fetched.
  case "$href" in
    //*) continue ;;
    /*) ;;
    *) continue ;;
  esac
  # `-f` and the exit status, as for the fonts below: a 200 whose body is cut short is
  # not a delivered sheet (it would hide every font named after the cut).
  code=$(curl -sS -f -o sheet.css -w '%{http_code}' "$BASE$href") || code="curl exit $?"
  if [ "$code" = 200 ] && grep -q '@font-face' sheet.css && grep -q 'Inter' sheet.css; then
    sheet="$href"
    break
  fi
done < css-urls.txt
if [ -n "$sheet" ]; then
  ok "the page's stylesheet answers 200 and carries @font-face and Inter"
  # Every font the sheet names, not the first: a face the preview does not serve would
  # otherwise pass here (the consumer job only counts files on disk).
  node -e '
const fs = require("fs");
const css = fs.readFileSync("sheet.css", "utf8");
const urls = [...css.matchAll(/url\(\s*["\x27]?([^"\x27)]*\.woff2[^"\x27)]*)["\x27]?\s*\)/g)].map((m) => m[1]);
fs.writeFileSync("font-urls.txt", urls.join("\n") + (urls.length ? "\n" : ""));
' || true
  [ -s font-urls.txt ] || bad "the stylesheet names no font"
  while IFS= read -r font_url; do
    [ -n "$font_url" ] || continue
    case "$font_url" in
      http*|//*)
        # The CSP allows 'self' alone: a font from anywhere else would be blocked in the
        # browser, so the smoke must not fetch it from the runner and call that a pass.
        bad "the stylesheet names a font outside the preview (${font_url}): fonts must be same-origin"
        ;;
      *)
        case "$font_url" in
          /*) resolved="$BASE$font_url" ;;
          *) resolved="$BASE${sheet%/*}/${font_url#./}" ;;
        esac
        # `-f` and the exit status: a 200 whose body is cut short is not a delivered font.
        rm -f font.bin
        font_code=$(curl -sS -f -o font.bin -w '%{http_code}' "$resolved") || font_code="curl exit $?"
        font_magic=$(head -c 4 font.bin 2>/dev/null || true)
        if [ "$font_code" = 200 ] && [ "$font_magic" = wOF2 ]; then
          ok "a font the stylesheet names is served by the preview itself, 200 and WOFF2 (${font_url})"
        else
          bad "font ${font_url} answered ${font_code}, magic '${font_magic}'"
        fi
        ;;
    esac
  done < font-urls.txt
else
  bad "no stylesheet carries @font-face and Inter"
fi

# --- K3: links, sidebar and search never expose a hidden page -------------------
curl -s "$BASE/docs/public" -o public.html
if grep -q 'link to internal' public.html && ! grep -q '/docs/internal' public.html; then
  ok "a link to a hidden page renders as plain text"
else
  bad "a link to a hidden page still renders as an anchor"
fi
if ! grep -q '/docs/secret' public.html; then
  ok "the sidebar omits the level-4 page"
else
  bad "the sidebar lists the level-4 page"
fi
if grep -q 'href="/_strata/login?next=%2Fdocs%2Fpublic"' public.html; then
  ok "the header shows a sign-in link that returns to the page (next=/docs/public)"
else
  bad "the header's sign-in link is missing or does not carry next=/docs/public"
fi

hits=$(curl -s "$BASE/_strata/search?q=needle")
if echo "$hits" | grep -q '"path":"/public"' && ! echo "$hits" | grep -q '"path":"/secret"' &&
  ! echo "$hits" | grep -q '"path":"/internal"'; then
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

# --- K15: the operator route, with the secret unset -----------------------------
# The preview runs without OPERATOR_TOKEN, which is exactly K15's "unset" case:
# the route must be indistinguishable from a missing one, and write nothing.
for header in '' 'Authorization: Bearer definitely-wrong'; do
  if [ -z "$header" ]; then
    code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/_strata/admin/import" -d '[]')
  else
    code=$(curl -s -o /dev/null -w '%{http_code}' -X POST -H "$header" "$BASE/_strata/admin/import" -d '[]')
  fi
  [ "$code" = 404 ] && ok "operator import without the secret → 404" || bad "operator import answered $code"
done
curl -s -o page404.html "$BASE/docs/nothing-here"
curl -s -o import404.html -X POST -H 'Authorization: Bearer definitely-wrong' "$BASE/_strata/admin/import" -d '[]'
if cmp -s import404.html page404.html; then
  ok "the operator 404 is the same bytes as any other 404"
else
  bad "the operator 404 differs from the one renderer"
fi

# --- P7: the push route honours no cookie and no unknown token ------------------
# The smoke database holds no push source, so even a well-formed push with any
# token must be the one 404.
curl -s -o push404.html -X POST "$BASE/_strata/sync/push" \
  -H 'content-type: application/json' -d '{"head":"smoke","files":[]}'
if [ "$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/_strata/sync/push" \
  -H 'content-type: application/json' -d '{"head":"smoke","files":[]}')" = 404 ] && cmp -s push404.html page404.html; then
  ok "the push route without a valid token is the same bytes as any other 404"
else
  bad "the push route's 404 differs from the one renderer"
fi
cookie404=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/_strata/sync/push" \
  -H 'content-type: application/json' -H 'cookie: __Host-strata=smoke' -d '{"head":"smoke","files":[]}')
[ "$cookie404" = 404 ] && ok "a cookie session never authorises the push route" || bad "the push route answered a cookie with $cookie404"
# A 404 page sends no `next` (it would be `/404`): sign-in returns the reader via
# the Referer instead, and the requested path is never reflected into the body
# (K2, R-P5A m2).
if grep -q 'href="/_strata/login"' page404.html && ! grep -q 'nothing-here' page404.html; then
  ok "the 404 page's sign-in link carries no next and reflects no requested path"
else
  bad "the 404 page's sign-in link carries a next, or the body names the requested path"
fi

# --- K5: no cached copy survives a level change --------------------------------
before=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/docs/flip")
pnpm exec wrangler d1 execute strata-wiki --local --yes \
  --command "UPDATE revisions SET level = 4 WHERE id = 103" > flip.log 2>&1 ||
  bad "could not raise the level in the local D1"
after=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/docs/flip")
if [ "$before" = 200 ] && [ "$after" = 404 ]; then
  ok "raising the level hides the page immediately (no cached copy)"
else
  bad "level change did not take effect: $before → $after"
  tail -5 flip.log
fi

# --- §8: headers and CSP hashes ------------------------------------------------
csp_header=$(curl -sI "$BASE/docs/" | tr -d '\r' | grep -i '^content-security-policy:' | sed 's/^[^:]*: //')
if echo "$csp_header" | grep -q "script-src 'self'" && echo "$csp_header" | grep -q 'frame-ancestors' &&
  ! echo "$csp_header" | grep -q "script-src[^;]*'unsafe-inline'"; then
  ok "CSP carries script-src without 'unsafe-inline', and frame-ancestors"
else
  bad "CSP is incomplete: ${csp_header:-none}"
fi
node scripts/csp-hashes.mjs "$csp_header" page.html page404.html public.html && ok "every inline script is in the fixed CSP list" || bad "an inline script is not in src/csp.ts"
csp_404=$(curl -s -o /dev/null -D - "$BASE/docs/nothing-here" | tr -d '\r' | grep -i '^content-security-policy:' | sed 's/^[^:]*: //')
[ "$csp_404" = "$csp_header" ] && ok "the CSP is the same fixed policy on every page" || bad "the CSP differs between pages"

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

# --- P2 wiring: sign-in routes exist (503 without OIDC secrets, never 404) ----
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/_strata/login")
[ "$code" != 404 ] && ok "/_strata/login is routed ($code)" || bad "/_strata/login is not routed"
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/_strata/logout")
[ "$code" = 403 ] && ok "/_strata/logout refuses a cross-origin POST (K8)" || bad "/_strata/logout answered $code"
# A same-origin sign-out hands off by meta refresh, not a 302 that the page's
# `form-action 'self'` would block on its way to the IdP (R-P5A M2).
out=$(curl -s -i -X POST -H "Origin: $BASE" "$BASE/_strata/logout")
if echo "$out" | head -1 | grep -q ' 200' && echo "$out" | grep -qi 'http-equiv="refresh"' && ! echo "$out" | grep -qi '^location:'; then
  ok "/_strata/logout hands off by meta refresh (no 302)"
else
  bad "/_strata/logout did not answer with the refresh hand-off"
fi
# Same-site form POSTs keep their Origin only under a referrer policy that allows it (R-P5A M1).
policy=$(curl -s -D - -o /dev/null "$BASE/docs/" | tr -d '\r' | awk -F': ' 'tolower($1)=="referrer-policy"{print $2}')
[ "$policy" = same-origin ] && ok "Referrer-Policy is same-origin" || bad "Referrer-Policy is '$policy'"

# --- P3 wiring: the editor, its endpoints and its script are routed ----------
# The editor needs page:write, so it is Strata's one 404 for this anonymous run.
# (Not compared byte-for-byte with /docs/*: the renderer is shared, but the URL
# differs, so a canonical or current-link marker may differ; the K2 byte checks
# above own the page-object case.)
code=$(curl -s -o edit404.html -w '%{http_code}' "$BASE/_strata/edit/public")
if [ "$code" = 404 ] && grep -q 'This page could not be found' edit404.html; then
  ok "the editor without page:write renders Strata's 404"
else
  bad "the editor answered $code without Strata's 404 page"
  head -5 edit404.html
fi

# The browser script is served from same origin, so script-src 'self' covers it.
curl -s -D editjs.hdr -o edit.js "$BASE/_strata/edit/client.js"
if [ "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/_strata/edit/client.js")" = 200 ] &&
  grep -qi '^content-type: text/javascript' editjs.hdr && grep -q 'data-strata-editor' edit.js; then
  ok "/_strata/edit/client.js serves the editor script"
else
  bad "the editor script is not served (the editor would be inert)"
  head -5 editjs.hdr
fi

# Every editor write is same-origin (K8); this run has no session, so a
# same-origin POST is a 403 for permissions rather than a 404.
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST -H 'content-type: application/json' \
  -H 'Origin: https://evil.example' -d '{"action":"save","level":1}' "$BASE/_strata/edit/write/public")
[ "$code" = 403 ] && ok "/_strata/edit/write refuses a cross-origin POST (K8)" || bad "editor write answered $code"
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST -H 'content-type: application/json' \
  -H "Origin: $BASE" -d '{"action":"save","level":1}' "$BASE/_strata/edit/write/public")
[ "$code" = 403 ] && ok "/_strata/edit/write needs page:write" || bad "editor write answered $code without a session"

# --- N1: projects as namespaces, teaser mode, the projection, triggers --------
# K2: a row of another project at the same path is absent from every read.
d1_exec() { pnpm exec wrangler d1 execute strata-wiki --local --yes --command "$1" > d1.log 2>&1; }
d1_scalar() {
  pnpm exec wrangler d1 execute strata-wiki --local --yes --json --command "$1" 2>/dev/null |
    node -e 'let s="";process.stdin.on("data",(d)=>{s+=d}).on("end",()=>{const m=s.match(/\[[\s\S]*\]/);if(!m){process.stdout.write("ERR");return}try{const j=JSON.parse(m[0]);const row=j[0]&&j[0].results&&j[0].results[0];process.stdout.write(row?String(Object.values(row)[0]):"ERR")}catch(e){process.stdout.write("ERR")}})'
}

curl -s "$BASE/docs/public" -o proj-public.html
ghost_code=$(curl -s -o proj-ghost.html -w '%{http_code}' "$BASE/docs/ghost-only")
missing_code=$(curl -s -o proj-missing.html -w '%{http_code}' "$BASE/docs/nothing-ghost")
ghost_search=$(curl -s "$BASE/_strata/search?q=Ghost")
if grep -q 'Public notes' proj-public.html && ! grep -q 'Ghost public' proj-public.html &&
  ! grep -q 'Ghost public' page.html &&
  [ "$ghost_code" = 404 ] && [ "$missing_code" = 404 ] && cmp -s proj-ghost.html proj-missing.html &&
  [ "$ghost_search" = "[]" ]; then
  ok "k2-projects-same-path: a row of another project at the same path is absent (page, sidebar, search)"
else
  bad "k2-projects-same-path: a row of another project reached a reader"
fi

# K15: the projection route without the operator secret is the one 404, same bytes
# as a fresh miss (the sidebar changed since page404.html was fetched after the
# K5 flip hid a page).
curl -s -o projects404.html -X POST "$BASE/_strata/admin/projects" -d '[]'
curl -s -o miss-now.html "$BASE/docs/nothing-now"
proj404_code=$(curl -s -o /dev/null -w '%{http_code}' -X POST -H 'Authorization: Bearer wrong' \
  "$BASE/_strata/admin/projects" -d '[]')
if [ "$proj404_code" = 404 ] && cmp -s projects404.html miss-now.html; then
  ok "k15-projects-route-404: the projects route without the secret is the one 404"
else
  bad "k15-projects-route-404: the projects route answered $proj404_code or different bytes"
fi

# Teaser mode (A5: nothing in N1 writes the column; the smoke sets it directly).
d1_exec "UPDATE site SET restricted_mode = 'teaser' WHERE id = 1"
teaser_before=$(d1_scalar "SELECT count(*) AS n FROM audit WHERE action = 'teaser_view'")
teaser_code=$(curl -s -D teaser.hdr -o teaser.html -w '%{http_code}' "$BASE/docs/internal")
teaser_cache=$(tr -d '\r' < teaser.hdr | grep -i '^cache-control:' | sed 's/^[^:]*: *//' | tr '[:upper:]' '[:lower:]')
teaser_after=$(d1_scalar "SELECT count(*) AS n FROM audit WHERE action = 'teaser_view'")
if [ "$teaser_code" = 403 ] && [ "$teaser_cache" = "private, no-store" ] &&
  grep -q 'Internal notes' teaser.html && grep -q 'level 2' teaser.html &&
  grep -q '/_strata/login?next=%2Fdocs%2Finternal' teaser.html && ! grep -q 'Internal needle body' teaser.html &&
  [ "$teaser_before" != ERR ] && [ "$teaser_after" = "$((teaser_before + 1))" ]; then
  ok "k2-teaser-view: GET is 403 Restricted (title, level, sign-in link, K5 headers) with one teaser_view row"
else
  bad "k2-teaser-view: answered $teaser_code cache ${teaser_cache:-missing} or wrong body/audit ($teaser_before -> $teaser_after)"
fi
head_before=$(d1_scalar "SELECT count(*) AS n FROM audit WHERE action = 'teaser_view'")
head_read=$(curl -s -I -o /dev/null -w '%{http_code} %{size_download}' "$BASE/docs/internal")
head_code=${head_read%% *}
head_size=${head_read##* }
head_after=$(d1_scalar "SELECT count(*) AS n FROM audit WHERE action = 'teaser_view'")
if [ "$head_code" = 403 ] && [ "$head_size" = 0 ] && [ "$head_after" = "$((head_before + 1))" ]; then
  ok "k2-teaser-head: HEAD is the same 403, no body, and one teaser_view row"
else
  bad "k2-teaser-head: HEAD answered $head_code size $head_size audit $head_before -> $head_after"
fi
curl -s "$BASE/docs/" -o teaser-index.html
teaser_search=$(curl -s "$BASE/_strata/search?q=Internal")
if grep -q 'Internal notes (level 2)' teaser-index.html && ! grep -q 'Internal needle body' teaser-index.html &&
  echo "$teaser_search" | grep -q '"title":"Internal notes"' && echo "$teaser_search" | grep -q '"level":2' &&
  echo "$teaser_search" | grep -q '"snippet":""' && ! echo "$teaser_search" | grep -q 'Internal needle body'; then
  ok "k3-teaser-listing: the sidebar and search list title and level only, never the body"
else
  bad "k3-teaser-listing: the teaser listing leaked the body or omitted the title and level"
fi
d1_exec "UPDATE site SET restricted_mode = 'hidden' WHERE id = 1"

# Triggers (K20, L6): generation, the write pause, withdrawals.
gen_before=$(d1_scalar "SELECT generation FROM site WHERE id = 1")
d1_exec "UPDATE pages SET title = 'Public notes probe' WHERE id = 100"
d1_exec "INSERT INTO pages (id, project_id, path, title, status, source) VALUES (303, 1, '/draft-gen', 'Draft gen', 'draft', 'web')"
gen_after=$(d1_scalar "SELECT generation FROM site WHERE id = 1")
d1_exec "UPDATE pages SET title = 'Public notes' WHERE id = 100"
d1_exec "DELETE FROM pages WHERE id = 303"
if [ "$gen_before" != ERR ] && [ "$gen_after" = "$((gen_before + 1))" ]; then
  ok "projects-trigger-generation: a published write bumps generation, a draft insert does not"
else
  bad "projects-trigger-generation: generation $gen_before -> $gen_after"
fi
d1_exec "UPDATE site SET publishing_build_id = 'smoke-pause' WHERE id = 1"
pause_output=$(pnpm exec wrangler d1 execute strata-wiki --local --yes \
  --command "UPDATE pages SET title = 'paused' WHERE id = 100" 2>&1)
pause_rc=$?
d1_exec "INSERT INTO audit (actor_sub, action) VALUES ('smoke', 'pause-ok')"
audit_pause_rc=$?
pause_title=$(d1_scalar "SELECT title FROM pages WHERE id = 100")
d1_exec "UPDATE site SET publishing_build_id = NULL WHERE id = 1"
if [ "$pause_rc" != 0 ] && echo "$pause_output" | grep -qi 'paused' && [ "$audit_pause_rc" = 0 ] &&
  [ "$pause_title" = "Public notes" ]; then
  ok "projects-trigger-pause: a paused write is refused, nothing lands, and an audit write passes"
else
  bad "projects-trigger-pause: rc=$pause_rc audit_rc=$audit_pause_rc title=$pause_title"
fi
# Withdrawals write on the forbidding write itself: a published public page deleted
# under the trigger writes one row with its key list (the revision triggers are gone:
# revisions are immutable).
d1_exec "INSERT INTO pages (id, project_id, path, title, \"order\", status, source) VALUES (304, 1, '/wd-smoke', 'Withdraw', 9, 'published', 'web')"
d1_exec "INSERT INTO revisions (id, project_id, page_id, body_md, title, level) VALUES (304, 1, 304, 'wd', 'Withdraw', 1)"
d1_exec "UPDATE pages SET head_revision_id = 304, published_revision_id = 304 WHERE id = 304"
d1_exec "DELETE FROM pages WHERE id = 304"
wd_count=$(d1_scalar "SELECT count(*) AS n FROM withdrawals WHERE page_id = 304")
wd_keys=$(d1_scalar "SELECT keys_json FROM withdrawals WHERE page_id = 304 ORDER BY id DESC LIMIT 1")
if [ "$wd_count" != ERR ] && [ "$wd_count" -ge 1 ] && echo "$wd_keys" | grep -q '/docs/wd-smoke'; then
  ok "projects-trigger-withdrawal: deleting a published page wrote one withdrawals row with its key list"
else
  bad "projects-trigger-withdrawal: count=$wd_count keys=$wd_keys"
fi

# The projection route with the operator token (K15, K8, A3): restart the one
# preview with the throwaway secret in .dev.vars (never committed; the build
# snapshots dist/server/.dev.vars, copied here as B2 records).
kill "$SERVER" 2>/dev/null || true
sleep 1
printf 'OPERATOR_TOKEN=smoke-operator-token\n' > .dev.vars
cp .dev.vars dist/server/.dev.vars
pnpm exec astro preview --port "$PORT" > preview2.log 2>&1 &
SERVER=$!
for _ in $(seq 1 60); do
  curl -fsS "$BASE/docs/" -o /dev/null && break
  sleep 1
done
proj_resp=$(curl -s -w '\n%{http_code}' -X POST \
  -H 'Authorization: Bearer smoke-operator-token' -H 'content-type: application/json' \
  -d '[{"slug":"root"},{"slug":"ghost","source_kind":"github_push"},{"slug":"docs","source_kind":"github_pull","registry_id":"smoke","registry_version":1}]' \
  "$BASE/_strata/admin/projects")
proj_code=$(printf '%s' "$proj_resp" | tail -n 1)
proj_body=$(printf '%s' "$proj_resp" | sed '$d')
proj_refuse=$(curl -s -o proj-refuse.json -w '%{http_code}' -X POST \
  -H 'Authorization: Bearer smoke-operator-token' -H 'content-type: application/json' \
  -d '[{"slug":"root"},{"slug":"docs"}]' "$BASE/_strata/admin/projects")
proj_audits=$(d1_scalar "SELECT count(*) AS n FROM audit WHERE action = 'project_project'")
kill "$SERVER" 2>/dev/null || true
rm -f .dev.vars dist/server/.dev.vars
if [ "$proj_code" = 200 ] && echo "$proj_body" | grep -q '"slug":"docs"' &&
  echo "$proj_body" | grep -q '"registry_version":1' &&
  [ "$proj_refuse" = 409 ] && grep -q '"counts"' proj-refuse.json && grep -q '"pages"' proj-refuse.json &&
  [ "$proj_audits" != ERR ] && [ "$proj_audits" -ge 1 ]; then
  ok "projects-projection: the operator token upserts the projection, audits it, and refuses to orphan content"
else
  bad "projects-projection: status=$proj_code refuse=$proj_refuse audits=$proj_audits body=$proj_body"
fi

rm -f object.bin
exit $fail
