#!/usr/bin/env bash
# N3: HTTP probes for the site's three calls on the control plane's Bun entry (design v0.8 §3.1
# 559-564, §3.3, §6.1, §6.3; K7, K12, K15): the site lease (taken, a second take 409, released
# by holder and epoch, taken again at the next epoch), the pull credential release (401 without
# the site token or with a cookie, the one 404 for an unknown token and for a project that is
# not the site's, 200 with the credential and one credential_release row) and build_queued
# (201 once, then 200 with the same row; one builds row, one build_queued row, one
# project_trigger row; another project is the one 404).
#
# Run from the repository root against a control entry seeded by
# test/bun/control-seed-n3.test.ts. Environment: BASE (http://127.0.0.1:4604), SITE_TOKEN (the
# seeded site's operator token), PROJECT_ID (the seeded pull project's registry id), DB_FILE
# (the control data directory's registry.db).
set -uo pipefail

BASE=${STRATA_PROBE_BASE:-${BASE:-}}
[ -n "$BASE" ] || { echo "BASE or STRATA_PROBE_BASE is required" >&2; exit 1; }
SITE_TOKEN=${SITE_TOKEN:?SITE_TOKEN}
PROJECT_ID=${PROJECT_ID:?PROJECT_ID}
DB_FILE=${DB_FILE:?DB_FILE}
fail=0
N3_BODY=$(mktemp) || exit 1
trap 'rm -f "$N3_BODY"' EXIT

result() {
  local label=$1 rc=$2
  shift 2
  echo "N3_RESULT label=$label rc=$rc $*"
  [ "$rc" = 0 ] || fail=1
}

# curl-args... → the HTTP status; the body lands in $N3_BODY.
code_of() {
  curl -s -o "$N3_BODY" -w '%{http_code}' "$@" 2>/dev/null || echo 000
}

# sql → the first column of the first row, read through the store's Bun facade.
count() {
  DB_FILE="$DB_FILE" SQL="$1" bun -e '
    import { openBunDb } from "./src/store/bun-db";
    const db = openBunDb(process.env.DB_FILE);
    try {
      const row = await db.prepare(process.env.SQL).first();
      console.log(Object.values(row)[0]);
    } finally { db.close(); }
  ' 2>/dev/null
}

LEASE="$BASE/_strata/c/registry/sites/self/lease"
CRED="$BASE/_strata/c/registry/sites/self/projects/$PROJECT_ID/credential"
EVENTS="$BASE/_strata/c/registry/sites/self/events"
AUTH=(-H "Authorization: Bearer $SITE_TOKEN")
JSON=(-H 'content-type: application/json')
EVENT="{\"type\":\"build_queued\",\"project_id\":$PROJECT_ID,\"kind\":\"ingest\",\"trigger\":\"manual\",\"mode\":\"server\"}"

# --- K15/K7: the credential release -------------------------------------------
none=$(code_of "$CRED")
unknown=$(code_of -H 'Authorization: Bearer unknown-site-token-n3-0001' "$CRED")
cookie=$(code_of -H 'Cookie: __Host-strata=n3' "$CRED")
foreign=$(code_of "${AUTH[@]}" "$BASE/_strata/c/registry/sites/self/projects/999999/credential")
# The other seeded site's token on this site's project: the same one 404 (K15).
other_site=$(code_of -H "Authorization: Bearer ${SITE_TOKEN}-other" "$CRED")
releases_before=$(count "SELECT count(*) FROM registry_audit WHERE action = 'credential_release'")
released=$(code_of "${AUTH[@]}" "$CRED")
releases_after=$(count "SELECT count(*) FROM registry_audit WHERE action = 'credential_release'")
shape=no
if grep -q '"app_id":"123456"' "$N3_BODY" && grep -q '"installation_id":"42"' "$N3_BODY" && grep -q '"private_key":"' "$N3_BODY"; then shape=yes; fi
leak=no
if grep -qi 'ciphertext\|v1:' "$N3_BODY"; then leak=yes; fi
if [ "$none" = 401 ] && [ "$unknown" = 404 ] && [ "$cookie" = 401 ] && [ "$foreign" = 404 ] && [ "$other_site" = 404 ] &&
  [ "$released" = 200 ] && [ "$shape" = yes ] && [ "$leak" = no ] && [ -n "$releases_before" ] && [ "$releases_after" = "$((releases_before + 1))" ]; then
  result n3-credential-release-k15 0 "none=$none unknown=$unknown cookie=$cookie foreign=$foreign other_site=$other_site released=$released shape=$shape leak=$leak credential_release=$releases_before->$releases_after"
else
  result n3-credential-release-k15 1 "none=$none unknown=$unknown cookie=$cookie foreign=$foreign other_site=$other_site released=$released shape=$shape leak=$leak credential_release=${releases_before:-none}->${releases_after:-none}"
fi

# --- §6.3/§4.1: the site lease -------------------------------------------------
take1=$(code_of -X POST "${AUTH[@]}" "${JSON[@]}" --data '{"holder":"n3-probe","ttl":60}' "$LEASE")
take2=$(code_of -X POST "${AUTH[@]}" "${JSON[@]}" --data '{"holder":"n3-probe-b","ttl":60}' "$LEASE")
bad_ttl=$(code_of -X POST "${AUTH[@]}" "${JSON[@]}" --data '{"holder":"n3-probe","ttl":0}' "$LEASE")
wrong_holder=$(code_of -X DELETE "${AUTH[@]}" "${JSON[@]}" --data '{"holder":"n3-probe-b","epoch":1}' "$LEASE")
freed=$(code_of -X DELETE "${AUTH[@]}" "${JSON[@]}" --data '{"holder":"n3-probe","epoch":1}' "$LEASE")
take3=$(code_of -X POST "${AUTH[@]}" "${JSON[@]}" --data '{"holder":"n3-probe-b","ttl":60}' "$LEASE")
epoch3=$(grep -o '"epoch":[0-9]*' "$N3_BODY" | cut -d: -f2)
if [ "$take1" = 200 ] && [ "$take2" = 409 ] && [ "$bad_ttl" = 400 ] && [ "$wrong_holder" = 409 ] && [ "$freed" = 200 ] &&
  [ "$take3" = 200 ] && [ "$epoch3" = 2 ]; then
  result n3-lease-take-held-release 0 "take=$take1 second=$take2 bad_ttl=$bad_ttl wrong_holder=$wrong_holder release=$freed retake=$take3 epoch=$epoch3"
else
  result n3-lease-take-held-release 1 "take=$take1 second=$take2 bad_ttl=$bad_ttl wrong_holder=$wrong_holder release=$freed retake=$take3 epoch=${epoch3:-none}"
fi

# --- §6.1: build_queued, one queued build per project and kind -----------------
first=$(code_of -X POST "${AUTH[@]}" "${JSON[@]}" --data "$EVENT" "$EVENTS")
first_created=$(grep -o '"created":[a-z]*' "$N3_BODY" | cut -d: -f2)
build_id=$(grep -o '"id":[0-9]*' "$N3_BODY" | head -1 | cut -d: -f2)
second=$(code_of -X POST "${AUTH[@]}" "${JSON[@]}" --data "$EVENT" "$EVENTS")
second_created=$(grep -o '"created":[a-z]*' "$N3_BODY" | cut -d: -f2)
second_id=$(grep -o '"id":[0-9]*' "$N3_BODY" | head -1 | cut -d: -f2)
foreign_event=$(code_of -X POST "${AUTH[@]}" "${JSON[@]}" --data '{"type":"build_queued","project_id":999999,"kind":"ingest","trigger":"manual","mode":"server"}' "$EVENTS")
builds=$(count "SELECT count(*) FROM builds WHERE kind = 'ingest'")
queued_rows=$(count "SELECT count(*) FROM registry_audit WHERE action = 'build_queued'")
trigger_rows=$(count "SELECT count(*) FROM registry_audit WHERE action = 'project_trigger'")
if [ "$first" = 201 ] && [ "$first_created" = true ] && [ "$second" = 200 ] && [ "$second_created" = false ] &&
  [ -n "$build_id" ] && [ "$build_id" = "$second_id" ] && [ "$foreign_event" = 404 ] &&
  [ "$builds" = 1 ] && [ "$queued_rows" = 1 ] && [ "$trigger_rows" = 1 ]; then
  result n3-build-queued-once 0 "first=$first created=$first_created second=$second created_again=$second_created build_id=$build_id foreign=$foreign_event builds=$builds build_queued_rows=$queued_rows project_trigger_rows=$trigger_rows"
else
  result n3-build-queued-once 1 "first=$first created=${first_created:-none} second=$second created_again=${second_created:-none} build_id=${build_id:-none} second_id=${second_id:-none} foreign=$foreign_event builds=${builds:-none} build_queued_rows=${queued_rows:-none} project_trigger_rows=${trigger_rows:-none}"
fi

# --- §6.4 (fix 1, B2): the completion event ends the queued build; the next event queues again ---
FINISH="{\"type\":\"build_finished\",\"build_id\":$build_id,\"state\":\"active\",\"error_category\":null}"
FOREIGN_FINISH="{\"type\":\"build_finished\",\"build_id\":999999,\"state\":\"active\",\"error_category\":null}"
ended=$(code_of -X POST "${AUTH[@]}" "${JSON[@]}" --data "$FINISH" "$EVENTS")
ended_state=$(grep -o '"state":"[a-z]*"' "$N3_BODY" | head -1 | cut -d: -f2 | tr -d '"')
again=$(code_of -X POST "${AUTH[@]}" "${JSON[@]}" --data "$EVENT" "$EVENTS")
again_created=$(grep -o '"created":[a-z]*' "$N3_BODY" | cut -d: -f2)
again_id=$(grep -o '"id":[0-9]*' "$N3_BODY" | head -1 | cut -d: -f2)
foreign_finish=$(code_of -X POST "${AUTH[@]}" "${JSON[@]}" --data "$FOREIGN_FINISH" "$EVENTS")
twice=$(code_of -X POST "${AUTH[@]}" "${JSON[@]}" --data "$FINISH" "$EVENTS")
run_rows=$(count "SELECT count(*) FROM registry_audit WHERE action = 'build_run'")
builds_after=$(count "SELECT count(*) FROM builds WHERE kind = 'ingest'")
if [ "$ended" = 200 ] && [ "$ended_state" = active ] && [ "$again" = 201 ] && [ "$again_created" = true ] &&
  [ -n "$again_id" ] && [ "$again_id" != "$build_id" ] && [ "$foreign_finish" = 404 ] && [ "$twice" = 409 ] &&
  [ "$run_rows" = 1 ] && [ "$builds_after" = 2 ]; then
  result n3-trigger-repeats 0 "finish=$ended state=$ended_state again=$again created=$again_created id=$build_id->$again_id foreign=$foreign_finish twice=$twice build_run_rows=$run_rows builds=$builds_after"
else
  result n3-trigger-repeats 1 "finish=$ended state=${ended_state:-none} again=$again created=${again_created:-none} id=$build_id->${again_id:-none} foreign=$foreign_finish twice=$twice build_run_rows=${run_rows:-none} builds=${builds_after:-none}"
fi

exit $fail
