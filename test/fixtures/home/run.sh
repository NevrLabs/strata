#!/usr/bin/env bash
# §6's home rule, proved by builds. Assembles each case of the design's list in a
# throwaway directory and runs `astro build` there. A failure counts only when
# the build exits non-zero AND Strata's own refusal for that case is in its
# output — every line of it, not one word: a build that fails for any other
# reason (a missing dependency, a typo, Astro's own collision warning followed
# by an unrelated error) is not a pass. `--selftest` feeds the matcher such
# outputs and requires it to refuse them.
#
#   run.sh root    the checkout is the install: cases assemble under a fresh
#                  .wrangler/home.*/ of this run, and `strata` is the checkout's plugin
#   run.sh packed  cases assemble inside the consumer job's scratch project
#                  ($SCRATCH), and `strata` is the packed @nevrlabs/strata. The
#                  runner prints where that resolved: file identity is the point.
#
# One shape per run, in a directory of its own; the two CI jobs together run all
# twenty cases.
set -uo pipefail

# What each refusal must carry: the whole line Strata prints for that case
# (`src/plugin/index.js` and `src/plugin/home.js`), so an unrelated failure that
# happens to contain one word cannot pass. Several strings = all required.
CONFIGURED_SITE="strata: a configured redirect answers \`/\` → /docs/; remove it from \`redirects\` (home: 'site' answers \`/\`)."
CONFIGURED_DOCS="strata: a configured redirect answers \`/\` → /docs/; remove it from \`redirects\` (home: 'docs' answers \`/\`)."
TWO="strata: 2 routes answer \`/\`, not one:"
COMPETITOR='  - external endpoint src/competitor-endpoint.ts'
LANDING='  - project page src/pages/index.astro'
ENDPOINT="strata: \`/\` is answered by project endpoint src/pages/index.ts, not by project page {root}/src/pages/index.astro — home: 'site' wants one project page, {root}/src/pages/index.astro."
NONE="strata: no route answers \`/\`; home: 'site' wants one project page, {root}/src/pages/index.astro."
INVALID="strata: \`home\` is \"x\"; it must be 'docs' or 'site'"

# refused <log> <line>... — 0 when every line the case names is a whole line of the
# build's output: fixed string, whole line, read from a here-string, so there is no
# pipe to break under `pipefail` and a longer look-alike (`/docs/other/` for `/docs/`)
# or two halves on separate lines is not Strata's refusal.
refused() {
  local log=$1
  shift
  local line
  for line in "$@"; do
    grep -Fxq -- "$line" <<<"$log" || return 1
  done
}

# Without colour or a trailing CR, so a wrapped or tinted line still matches.
plain() { sed -E 's/\x1b\[[0-9;]*m//g; s/\r$//'; }


shape=${1:-root}
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../../.." && pwd)

case "$shape" in
  --selftest)
    ;;
  root)
    mkdir -p "$repo/.wrangler" || exit 1
    base=$(mktemp -d "$repo/.wrangler/home.XXXXXX") || exit 1
    plugin="$repo/src/plugin/index.js"
    bin="$repo/node_modules/.bin/astro"
    ;;
  packed)
    if [ -z "${SCRATCH:-}" ]; then
      echo "SCRATCH is unset: the packed shape runs in the consumer job" >&2
      exit 1
    fi
    mkdir -p "$SCRATCH" || exit 1
    base=$(mktemp -d "$SCRATCH/home.XXXXXX") || exit 1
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
  assembled_out=$(assemble "$dir" "$flags" $pages 2>&1)
  assembled=$?
  if [ "$assembled" != 0 ]; then
    fail=$((fail + 1))
    total=$((total + 1))
    echo "- ❌ case $n — $what ($id): the fixture could not be assembled — $(printf '%s\n' "$assembled_out" | tail -n 1)"
    return
  fi
  out=$(cd "$dir" && STRATA_HOME_CASE="$id" STRATA_HOME_PLUGIN="$plugin" "$bin" build 2>&1)
  status=$?
  out=$(printf '%s' "$out" | plain)
  total=$((total + 1))
  # `{root}` in a named line is the case's own directory as Astro reports it: the
  # physical path (its cwd, symlinks resolved), with the replacement quoted so a
  # path containing `&` is not rewritten.
  local dir_phys
  dir_phys=$(cd "$dir" && pwd -P)
  local -a lines=()
  local text
  for text in "$@"; do lines+=("${text//'{root}'/"$dir_phys"}"); done
  if [ "$expect" = ok ]; then
    if [ "$status" = 0 ]; then
      pass=$((pass + 1))
      echo "- ✅ case $n — $what ($id): built, as it must"
    else
      fail=$((fail + 1))
      echo "- ❌ case $n — $what ($id): expected a build, got status $status"
      printf '%s\n' "$out" | tail -n 20
    fi
  elif [ "$status" != 0 ] && refused "$out" "${lines[@]}"; then
    pass=$((pass + 1))
    echo "- ✅ case $n — $what ($id): refused by Strata — $(printf '%s\n' "$out" | grep -F 'strata:' | head -n 1)"
  else
    fail=$((fail + 1))
    echo "- ❌ case $n — $what ($id): expected Strata's refusal (${lines[*]}), got status $status"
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
  # One checked temporary parent for the controls below; nothing outside it is
  # removed, and a selftest that cannot create it stops here, before any control.
  cr=$(mktemp -d) || { echo "cannot create the selftest's directory" >&2; exit 1; }
  trap 'rm -rf "$cr"' EXIT
  mkdir -p "$cr/here/cases" "$cr/base" "$cr/bin" || exit 1
  : >"$cr/not-a-dir" || exit 1
  : >"$cr/here/cases/index.astro" || exit 1
  # The nested selftest and the assembly control see an `rm` that refuses everything
  # but clearing case 99's one fresh directory, so a regression here can never remove
  # anything.
  printf '#!/bin/sh\n[ $# = 2 ] && [ "$1" = -rf ] && [ -n "${CR_CASE99:-}" ] && [ "$2" = "$CR_CASE99" ] && exit 0\necho "blocked rm: $*" >&2\nexit 1\n' >"$cr/bin/rm" || exit 1
  chmod +x "$cr/bin/rm" || exit 1
  # The shim lets exactly one call through — `-rf <case 99's directory>` — and
  # nothing more; it never deletes, so these calls are safe to make.
  if PATH="$cr/bin:$PATH" CR_CASE99="$cr/base/case-99" rm -rf "$cr/base/case-99" extra 2>/dev/null; then bad 'the shim lets an extra argument through'; else good 'the shim refuses an extra argument'; fi
  if PATH="$cr/bin:$PATH" rm -rf 2>/dev/null; then bad 'the shim lets a bare -rf through when no directory is named'; else good 'the shim refuses a bare -rf'; fi
  if [ -z "${STRATA_SELFTEST_NESTED:-}" ]; then
    cr_out=$(STRATA_SELFTEST_NESTED=1 PATH="$cr/bin:$PATH" TMPDIR="$cr/not-a-dir" bash "$0" --selftest 2>&1)
    cr_status=$?
    if [ "$cr_status" = 1 ] && [[ $cr_out != *"selftest: "* ]] && [[ $cr_out == *"cannot create the selftest's directory"* ]]; then good 'no temporary directory stops the selftest before any control, saying so'; else bad 'a selftest without a temporary directory does not stop cleanly and say so'; printf '%s\n' "$cr_out" | head -n 3; fi
  fi
  root=/r/case-8
  endpoint=${ENDPOINT//'{root}'/$root}
  none=${NONE//'{root}'/$root}
  # Astro's own warning when two files answer `/` (static, as its manifest prints it),
  # followed by an unrelated error: not Strata's refusal for case 5.
  collision='The route "/" is defined in both "src/pages/index.astro" and "node_modules/@nevrlabs/strata/src/plugin/routes/home.ts". A static route cannot be defined more than once.
[ERROR] Could not resolve "../missing"'
  if refused "$collision" "$TWO" "$LANDING"; then bad 'a collision warning and an unrelated error pass case 5'; else good 'a collision warning and an unrelated error do not pass case 5'; fi
  if refused 'error building src/external-endpoint.ts' "$TWO" "$COMPETITOR"; then bad '"external" in a filename passes case 3'; else good '"external" in a filename does not pass case 3'; fi
  if refused 'endpoint "/docs/[...slug]" failed to compile' "$endpoint"; then bad '"endpoint" in a diagnostic passes case 8'; else good '"endpoint" in a diagnostic does not pass case 8'; fi
  if refused 'Error: "x" is not a valid specifier' "$INVALID"; then bad 'a bare "x" passes case 10'; else good 'a bare "x" does not pass case 10'; fi
  # Every line is required: the heading without a row is not Strata's refusal.
  if refused "$TWO
  - project page src/pages/index.astro" "$TWO" "$COMPETITOR"; then bad 'the heading without this competitor passes case 3'; else good 'the heading without this competitor does not pass case 3'; fi
  if refused "$TWO" "$TWO" "$LANDING"; then bad 'the heading without the landing passes case 5'; else good 'the heading without the landing does not pass case 5'; fi
  if refused "strata: \`/\` is answered by project endpoint src/pages/index.ts, not by external endpoint src/other.ts — home: 'site' wants one project page, $root/src/pages/index.astro." "$endpoint"; then bad 'the wrong-owner line passes case 8'; else good 'the wrong-owner line does not pass case 8'; fi
  if refused "$endpoint" "$endpoint"; then good 'the wrong-owner line passes case 8'; else bad 'the wrong-owner line is refused'; fi
  if refused "$none" "$none"; then good 'the no-route line passes case 9'; else bad 'the no-route line is refused'; fi
  if refused "$INVALID" "$INVALID"; then good 'the invalid-value line passes case 10'; else bad 'the invalid-value line is refused'; fi
  # Each line whole: a longer destination, or the value and the accepted ones on
  # separate lines, is not Strata's refusal.
  if refused "strata: a configured redirect answers \`/\` → /docs/other/; remove it from \`redirects\` (home: 'site' answers \`/\`)." "$CONFIGURED_SITE"; then bad 'a redirect to /docs/other/ passes cases 2 and 7'; else good 'a redirect to /docs/other/ does not pass cases 2 and 7'; fi
  if refused "$CONFIGURED_SITE" "$CONFIGURED_SITE" && refused "$CONFIGURED_DOCS" "$CONFIGURED_DOCS"; then good 'the configured-redirect lines pass cases 2, 6 and 7'; else bad 'a configured-redirect line is refused'; fi
  if refused "${INVALID%;*}
it must be 'docs' or 'site'" "$INVALID"; then bad 'the value and the accepted ones on separate lines pass case 10'; else good 'the value and the accepted ones on separate lines do not pass case 10'; fi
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
  cr_out=$(CR_CASE99="$cr/base/case-99" here="$cr/here" base="$cr/base" PATH="$cr/bin:$PATH" check 99 'an early failed copy' site '' 'index.astro' fail "$CONFIGURED_SITE" 2>&1)
  # The failure must be the copy's: the report carries `cp`'s own diagnostic.
  if printf '%s' "$cr_out" | grep -q 'the fixture could not be assembled' && printf '%s' "$cr_out" | grep -q 'cannot stat'; then good 'an early failed copy is reported as an assembly failure that names the copy'; else bad 'an early failed copy is not reported as an assembly failure that names the copy'; printf '%s\n' "$cr_out" | head -n 3; fi

  [ "$self" = 0 ] || exit 1
  exit 0
fi

# The ten cases of §6, each in both shapes. The lines are the whole ones Strata prints.
check 1 'the landing page alone'           site ''           'index.astro' ok
check 2 'the landing page and a / redirect' site 'redirect' 'index.astro' fail "$CONFIGURED_SITE"
check 3 'the landing page and a competitor' site 'competitor' 'index.astro' fail "$TWO" "$COMPETITOR"
check 4 'docs with no root'                docs ''           ''            ok
check 5 'docs with a project page'         docs ''           'index.astro' fail "$TWO" "$LANDING"
check 6 'docs with a / redirect'           docs 'redirect'   ''            fail "$CONFIGURED_DOCS"
check 7 'site with only a / redirect'      site 'redirect'   ''            fail "$CONFIGURED_SITE"
check 8 'site with only a project endpoint' site ''          'index.ts'    fail "$ENDPOINT"
check 9 'site with no root'                site ''           ''            fail "$NONE"
check 10 'home: x'                         x    ''           ''            fail "$INVALID"

echo "- $shape: $pass/$total passed"
[ "$fail" = 0 ] || exit 1
