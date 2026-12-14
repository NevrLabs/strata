#!/usr/bin/env bash
# §6's home rule, proved by builds. Assembles each case of the design's list in a
# throwaway directory and runs `astro build` there. A failure counts only when
# the build exits non-zero AND the expected text is in its output: a build that
# fails for any other reason (a missing dependency, a typo) is not a pass.
#
#   run.sh root    the checkout is the install: cases assemble under
#                  .wrangler/home/, and `strata` is the checkout's plugin
#   run.sh packed  cases assemble inside the consumer job's scratch project
#                  ($SCRATCH), and `strata` is the packed @nevrlabs/strata. The
#                  runner prints where that resolved: file identity is the point.
#
# One shape per run; the two CI jobs together run all twenty cases.
set -uo pipefail

shape=${1:-root}
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../../.." && pwd)

case "$shape" in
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
    echo "usage: $0 <root|packed>" >&2
    exit 1
    ;;
esac

pass=0
fail=0
total=0

# assemble <dir> <flags> <page files...>
assemble() {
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
}

# check <n> <what> <home> <flags> <pages> <ok|fail> [text the refusal must name]
check() {
  local n=$1 what=$2 mode=$3 flags=$4 pages=$5 expect=$6 text=${7:-}
  local dir="$base/case-$n"
  local id="$mode${flags:+,$flags}"
  local out status
  assemble "$dir" "$flags" $pages
  out=$(cd "$dir" && STRATA_HOME_CASE="$id" STRATA_HOME_PLUGIN="$plugin" "$bin" build 2>&1)
  status=$?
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
  elif [ "$status" != 0 ] && printf '%s' "$out" | grep -qF -- "$text"; then
    pass=$((pass + 1))
    echo "- ✅ case $n — $what ($id): refused, naming “$text”"
  else
    fail=$((fail + 1))
    echo "- ❌ case $n — $what ($id): expected a refusal naming “$text”, got status $status"
    printf '%s\n' "$out" | tail -n 20
  fi
}

# The ten cases of §6, each in both shapes.
check 1 'the landing page alone'          site ''           'index.astro' ok
check 2 'the landing page and a / redirect' site 'redirect' 'index.astro' fail 'configured redirect'
check 3 'the landing page and a competitor' site 'competitor' 'index.astro' fail 'external'
check 4 'docs with no root'               docs ''           ''            ok
check 5 'docs with a project page'        docs ''           'index.astro' fail 'src/pages/index.astro'
check 6 'docs with a / redirect'           docs 'redirect'   ''            fail 'configured redirect'
check 7 'site with only a / redirect'      site 'redirect'   ''            fail 'configured redirect'
check 8 'site with only a project endpoint' site ''          'index.ts'    fail 'endpoint'
check 9 'site with no root'                site ''           ''            fail 'no route answers'
check 10 'home: x'                         x    ''           ''            fail '"x"'

echo "- $shape: $pass/$total passed"
[ "$fail" = 0 ] || exit 1
