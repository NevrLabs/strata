#!/usr/bin/env bash
# §6's home rule, proved by builds. Assembles each case of the design's list in a
# throwaway directory and runs `astro build` there. A failure counts only when
# the build exits non-zero AND Strata's own refusal for that case is in its
# output — every line of it, not one word: a build that fails for any other
# reason (a missing dependency, a typo, Astro's own collision warning followed
# by an unrelated error) is not a pass. `--selftest` feeds the matcher such
# outputs and requires it to refuse them.
#
#   run.sh root    the checkout is the install: cases assemble under
#                  .wrangler/home/, and `strata` is the checkout's plugin
#   run.sh packed  cases assemble inside the consumer job's scratch project
#                  ($SCRATCH), and `strata` is the packed @nevrlabs/strata. The
#                  runner prints where that resolved: file identity is the point.
#
# One shape per run; the two CI jobs together run all twenty cases.
set -uo pipefail

# What each refusal must carry: the whole line Strata prints for that case
# (`src/plugin/index.js` and `src/plugin/home.js`), so an unrelated failure that
# happens to contain one word cannot pass. Several strings = all required.
CONFIGURED='configured redirect answers `/` → /docs/'
TWO='strata: 2 routes answer `/`, not one:'
COMPETITOR='external endpoint src/competitor-endpoint.ts'
LANDING='project page src/pages/index.astro'
ENDPOINT='`/` is answered by project endpoint src/pages/index.ts'
NOT_LANDING='not by project page'
NONE='strata: no route answers `/`'
INVALID='strata: `home` is "x"'
VALUES="it must be 'docs' or 'site'"

# refused <log> <text>... — 0 when every line the case names is in the build's output.
refused() {
  local log=$1
  shift
  local text
  for text in "$@"; do
    printf '%s' "$log" | grep -qF -- "$text" || return 1
  done
}

# Without colour, so a wrapped or tinted line still matches.
plain() { sed -E 's/\x1b\[[0-9;]*m//g'; }


shape=${1:-root}
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../../.." && pwd)

case "$shape" in
  --selftest)
    ;;
  root)
    base="$repo/.wrangler/home"
    plugin="$repo/src/plugin/index.js"
    bin="$repo/node_modules/.bin/astro"
    ;;
  packed)
    if [ -z "${SCRATCH:-}" ]; then
      echo "SCRATCH is unset: the packed shape runs in the consumer job" >&2
      exit 1
    fi
    base="$SCRATCH/home"
    plugin="@nevrlabs/strata"
    bin="$SCRATCH/node_modules/.bin/astro"
    echo "- packed install: $(readlink -f "$SCRATCH/node_modules/@nevrlabs/strata" 2>/dev/null || echo unresolved)"
    ;;
  *)
    echo "usage: $0 <root|packed|--selftest>" >&2
    exit 1
    ;;
esac

pass=0
fail=0
total=0

# assemble <dir> <flags> <page files...> — in a subshell under `set -e`, so a
# failed copy ends the case before Astro runs, and is never read as a refusal.
assemble() (
  set -euo pipefail
  local dir=$1 flags=$2
  shift 2
  rm -rf "$dir"
  mkdir -p "$dir/src/content/docs" "$dir/src/pages"
  : >"$dir/src/content/docs/.gitkeep"
  cp "$here/astro.config.mjs" "$here/wrangler.jsonc" "$dir/"
  cp "$here/src/content.config.ts" "$dir/src/content.config.ts"
  if [[ $flags == *competitor* ]]; then
    cp "$here/src/competitor.mjs" "$here/src/competitor-endpoint.ts" "$dir/src/"
  fi
  local page
  for page in "$@"; do
    cp "$here/cases/$page" "$dir/src/pages/$page"
  done
)

# check <n> <what> <home> <flags> <pages> <ok|fail> [lines the refusal must carry]
check() {
  local n=$1 what=$2 mode=$3 flags=$4 pages=$5 expect=$6
  shift 6
  local dir="$base/case-$n"
  local id="$mode${flags:+,$flags}"
  local out status
  # A plain command, not `if ! assemble`: in an `if` condition bash ignores
  # `errexit` for everything the function runs, its inner `set -e` included, so
  # an early failed copy followed by a good one would return zero.
  assemble "$dir" "$flags" $pages
  assembled=$?
  if [ "$assembled" != 0 ]; then
    fail=$((fail + 1))
    total=$((total + 1))
    echo "- ❌ case $n — $what ($id): the fixture could not be assembled"
    return
  fi
  out=$(cd "$dir" && STRATA_HOME_CASE="$id" STRATA_HOME_PLUGIN="$plugin" "$bin" build 2>&1)
  status=$?
  out=$(printf '%s' "$out" | plain)
  total=$((total + 1))
  if [ "$expect" = ok ]; then
    if [ "$status" = 0 ]; then
      pass=$((pass + 1))
      echo "- ✅ case $n — $what ($id): built, as it must"
    else
      fail=$((fail + 1))
      echo "- ❌ case $n — $what ($id): expected a build, got status $status"
      printf '%s\n' "$out" | tail -n 20
    fi
  elif [ "$status" != 0 ] && refused "$out" "$@"; then
    pass=$((pass + 1))
    echo "- ✅ case $n — $what ($id): refused by Strata — $(printf '%s\n' "$out" | grep -F 'strata:' | head -n 1)"
  else
    fail=$((fail + 1))
    echo "- ❌ case $n — $what ($id): expected Strata's refusal ($*), got status $status"
    printf '%s\n' "$out" | tail -n 20
  fi
}

if [ "$shape" = --selftest ]; then
  # The proofs' own proof: outputs the matcher must refuse, the lines it must
  # accept, an assembly failure that must be reported before Astro runs, and a
  # stop when this block's own setup cannot build its directory.
  self=0
  bad() { echo "- ❌ selftest: $1"; self=1; }
  good() { echo "- ✅ selftest: $1"; }
  root=/r/case-8
  endpoint=${ENDPOINT//'{root}'/$root}
  none=${NONE//'{root}'/$root}
  # Astro's own warning when two files answer `/` (static, as its manifest prints it),
  # followed by an unrelated error: not Strata's refusal for case 5.
  collision='The route "/" is defined in both "src/pages/index.astro" and "node_modules/@nevrlabs/strata/src/plugin/routes/home.ts" using static mode. A static route cannot be defined more than once.
[ERROR] Could not resolve "../missing"'
  if refused "$collision" "$TWO" "$LANDING"; then bad 'a collision warning and an unrelated error pass case 5'; else good 'a collision warning and an unrelated error do not pass case 5'; fi
  if refused 'error building src/external-endpoint.ts' "$TWO" "$COMPETITOR"; then bad '"external" in a filename passes case 3'; else good '"external" in a filename does not pass case 3'; fi
  if refused 'endpoint "/docs/[...slug]" failed to compile' "$ENDPOINT" "$NOT_LANDING"; then bad '"endpoint" in a diagnostic passes case 8'; else good '"endpoint" in a diagnostic does not pass case 8'; fi
  if refused 'Error: "x" is not a valid specifier' "$INVALID" "$VALUES"; then bad 'a bare "x" passes case 10'; else good 'a bare "x" does not pass case 10'; fi
  # Every line is required: the heading without a row is not Strata's refusal.
  if refused "$TWO
  - project page src/pages/index.astro" "$TWO" "$COMPETITOR"; then bad 'the heading without this competitor passes case 3'; else good 'the heading without this competitor does not pass case 3'; fi
  if refused "$TWO" "$TWO" "$LANDING"; then bad 'the heading without the landing passes case 5'; else good 'the heading without the landing does not pass case 5'; fi
  if refused "strata: \`/\` is answered by project endpoint src/pages/index.ts, not by external endpoint src/other.ts — home: 'site' wants one project page, $root/src/pages/index.astro." "$ENDPOINT" "$NOT_LANDING"; then bad 'the wrong-owner line passes case 8'; else good 'the wrong-owner line does not pass case 8'; fi
  if refused "strata: $ENDPOINT, $NOT_LANDING /site/src/pages/index.astro — home: 'site' wants one project page, /site/src/pages/index.astro." "$ENDPOINT" "$NOT_LANDING"; then good 'the wrong-owner line passes case 8'; else bad 'the wrong-owner line is refused'; fi
  if refused "strata: $NONE; home: 'site' wants one project page, /site/src/pages/index.astro." "$NONE"; then good 'the no-route line passes case 9'; else bad 'the no-route line is refused'; fi
  if refused "strata: $INVALID; $VALUES" "$INVALID" "$VALUES"; then good 'the invalid-value line passes case 10'; else bad 'the invalid-value line is refused'; fi
  # Each line whole: a longer destination, or the value and the accepted ones on
  # separate lines, is not Strata's refusal.
  if refused "strata: a configured redirect answers \`/\` → /docs/other/; remove it from \`redirects\` (home: 'site' answers \`/\`)." "$CONFIGURED"; then bad 'a redirect to /docs/other/ passes cases 2 and 7'; else good 'a redirect to /docs/other/ does not pass cases 2 and 7'; fi
  if refused "strata: $CONFIGURED; remove it from \`redirects\` (home: 'site' answers \`/\`)." "$CONFIGURED"; then good 'the configured-redirect line passes cases 2, 6 and 7'; else bad 'the configured-redirect line is refused'; fi
  if refused "${INVALID}
it must be 'docs' or 'site'" "$INVALID" "$VALUES"; then bad 'the value and the accepted ones on separate lines pass case 10'; else good 'the value and the accepted ones on separate lines do not pass case 10'; fi
  if refused "$TWO
  - project page src/pages/index.astro
  - external endpoint src/competitor-endpoint.ts" "$TWO" "$COMPETITOR"; then good 'the two-routes message passes case 3'; else bad 'the two-routes message is refused'; fi
  # A long log is no excuse: the lines are there, so the refusal counts.
  pad=$(head -c 1048576 /dev/zero | tr '\0' x)
  if refused "$TWO
$LANDING
$pad" "$TWO" "$LANDING"; then good 'a long log with every line is credited'; else bad 'a long log with every line is not credited'; fi
  # An early failed copy is an assembly failure, reported and never run: the
  # fixture directory here has the page but none of the files copied before it.
  cr_tmp=$(mktemp -d)
  mkdir -p "$cr_tmp/bin"
  : >"$cr_tmp/not-a-dir"
  printf '#!/bin/sh\necho "blocked rm: $*" >&2\nexit 1\n' >"$cr_tmp/bin/rm"
  chmod +x "$cr_tmp/bin/rm"
  if [ -z "${STRATA_SELFTEST_NESTED:-}" ]; then
    cr_out=$(STRATA_SELFTEST_NESTED=1 PATH="$cr_tmp/bin:$PATH" TMPDIR="$cr_tmp/not-a-dir" bash "$0" --selftest 2>/dev/null)
    if [ -z "$cr_out" ]; then good 'no temporary directory stops the selftest before any control'; else bad 'a selftest without a temporary directory still runs its controls'; fi
  fi
  cr_here=$here
  cr_base=${base:-}
  here=$(mktemp -d)
  mkdir -p "$here/cases"
  : >"$here/cases/index.astro"
  base=$(mktemp -d)
  cr_out=$(here="$here" base="$base" PATH="$cr_tmp/bin:$PATH" check 99 'an early failed copy' site '' 'index.astro' fail "$CONFIGURED" 2>&1)
  rm -rf "$here" "$base" "$cr_tmp"
  here=$cr_here
  base=$cr_base
  if printf '%s' "$cr_out" | grep -q 'the fixture could not be assembled'; then good 'an early failed copy is reported as an assembly failure'; else bad 'an early failed copy is not reported as an assembly failure'; printf '%s\n' "$cr_out" | head -n 3; fi

  [ "$self" = 0 ] || exit 1
  exit 0
fi

# The ten cases of §6, each in both shapes.
check 1 'the landing page alone'           site ''           'index.astro' ok
check 2 'the landing page and a / redirect' site 'redirect' 'index.astro' fail "$CONFIGURED"
check 3 'the landing page and a competitor' site 'competitor' 'index.astro' fail "$TWO" "$COMPETITOR"
check 4 'docs with no root'                docs ''           ''            ok
check 5 'docs with a project page'         docs ''           'index.astro' fail "$TWO" "$LANDING"
check 6 'docs with a / redirect'           docs 'redirect'   ''            fail "$CONFIGURED"
check 7 'site with only a / redirect'      site 'redirect'   ''            fail "$CONFIGURED"
check 8 'site with only a project endpoint' site ''          'index.ts'    fail "$ENDPOINT" "$NOT_LANDING"
check 9 'site with no root'                site ''           ''            fail "$NONE"
check 10 'home: x'                         x    ''           ''            fail "$INVALID" "$VALUES"

echo "- $shape: $pass/$total passed"
[ "$fail" = 0 ] || exit 1
