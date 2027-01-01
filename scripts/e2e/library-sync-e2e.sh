#!/usr/bin/env bash
#
# library-sync-e2e.sh — deployment-path E2E for library sync (issue #64,
# closes #20; v0.1.0 scope tracked in #67).
#
# Brings up the full docker compose stack (nginx-served web + server +
# Postgres + Redis), starts the real-Jellyfin fixture attached to the
# stack's network, and verifies through the public API:
#
#   1. username+password credential exchange works against real Jellyfin 12.x
#      (the save-time token exchange in media-servers/clients.ts)
#   2. the connectivity probe authenticates against real Jellyfin 12.x
#   3. server-level sync discovers both fixture libraries; per-library sync
#      pulls items; content types map to modules (movies→movies, tvshows→tv)
#   4. libraries and items land in Postgres (asserted via API and psql)
#   5. re-sync is incremental: a newly added file propagates with exactly one
#      new row, and every previously synced row is byte-identical (no churn)
#
# Everything is torn down afterwards (--keep preserves the stack for
# debugging). Requires: docker, ffmpeg, curl, node. First run builds both
# Docker images and can take several minutes.
#
# Usage: scripts/e2e/library-sync-e2e.sh [--keep]
set -euo pipefail
export LC_ALL=C

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
COMPOSE_FILE="$REPO_ROOT/compose.yml"
FIXTURE="$REPO_ROOT/scripts/e2e/jellyfin-fixture.sh"
PROJECT="mediarr-e2e"
JF_CONTAINER="mediarr-e2e-jellyfin"
JF_ALIAS="jellyfin"
JF_NETWORK="${PROJECT}_default"
JF_HOST_PORT="${MEDIARR_E2E_JF_PORT:-8098}"
MEDIARR_PORT="${MEDIARR_PORT:-8080}"
API="http://localhost:$MEDIARR_PORT/api/v1"
DEV_HEADER='MediaBrowser Client="Mediarr E2E", Device="Mediarr E2E Runner", DeviceId="mediarr-e2e-runner", Version="0.1.0"'

KEEP=0
for arg in "$@"; do
  case "$arg" in
    --keep) KEEP=1 ;;
    *) echo "library-sync-e2e: unknown option: $arg" >&2; exit 2 ;;
  esac
done

E2E_WORK="$(mktemp -d "${TMPDIR:-/tmp}/mediarr-e2e.XXXXXX")"
ENV_FILE="$E2E_WORK/mediarr.env"
JF_WORK="$E2E_WORK/jellyfin"
COOKIES="$E2E_WORK/cookies.txt"
JF_CRED="$JF_WORK/credentials"

step() { echo; echo "== $* =="; }
pass() { echo "   PASS: $*"; }
die() {
  echo "library-sync-e2e: FAILED: $*" >&2
  if [ "$KEEP" -eq 0 ]; then
    echo "   (torn down — rerun with --keep to debug; stack logs: docker compose -p $PROJECT logs)" >&2
  fi
  exit 1
}

compose() {
  docker compose -p "$PROJECT" -f "$COMPOSE_FILE" --env-file "$ENV_FILE" "$@"
}

psql() {
  compose exec -T postgres psql -U mediarr -d mediarr -At -v ON_ERROR_STOP=1 "$@"
}

json_field() {
  node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const v=JSON.parse(s);const x=v[process.argv[1]];console.log(x===undefined||x===null?"":String(x))}catch{console.log("")}})' "$1"
}

teardown() {
  local status=$?
  trap - EXIT
  if [ "$KEEP" -eq 1 ]; then
    echo
    echo "--keep: leaving stack ($PROJECT), fixture ($JF_CONTAINER) and workdir ($E2E_WORK) in place"
    exit "$status"
  fi
  echo
  echo "== teardown =="
  JELLYFIN_FIXTURE_WORKDIR="$JF_WORK" "$FIXTURE" down >/dev/null 2>&1 || true
  compose down -v >/dev/null 2>&1 || true
  rm -rf "$E2E_WORK"
  exit "$status"
}
trap teardown EXIT

# ---------------------------------------------------------------- preflight
step "preflight"
for tool in docker ffmpeg curl node; do
  command -v "$tool" >/dev/null 2>&1 || die "missing required tool: $tool"
done
docker info >/dev/null 2>&1 || die "docker daemon not reachable"
# Start from nothing so reruns are reproducible.
JELLYFIN_FIXTURE_WORKDIR="$JF_WORK" "$FIXTURE" down >/dev/null 2>&1 || true
compose down -v >/dev/null 2>&1 || true
pass "tools present, previous runs cleaned"

# ------------------------------------------------------------------- secrets
step "generating throwaway secrets (runtime-generated; never literal)"
gen_hex() { uuidgen | tr -d '-' | tr 'A-Z' 'a-z'; }
PG_PW="$(gen_hex | cut -c1-20)"
ADMIN_PW="$(gen_hex | cut -c1-20)"
CRED_KEY="$(gen_hex)$(gen_hex)"
(
  umask 077
  {
    echo "POSTGRES_PASSWORD=$PG_PW"
    echo "ADMIN_PASSWORD=$ADMIN_PW"
    echo "ADMIN_USERNAME=admin"
    echo "CREDENTIAL_KEY=$CRED_KEY"
  } > "$ENV_FILE"
)
# Length-only inspection (values must never be echoed — secret-masking pitfall).
cred_key_len=$(awk -F= '$1=="CREDENTIAL_KEY"{print length($2)}' "$ENV_FILE")
[ "$cred_key_len" = "64" ] || die "CREDENTIAL_KEY wrote $cred_key_len chars, expected 64 (masking suspected)"
pass "env file written ($ENV_FILE); CREDENTIAL_KEY length verified = 64"

# ------------------------------------------------------------- stack up/down
step "building and starting the compose stack (project $PROJECT)"
compose up -d --build >/dev/null || die "compose up failed"
pass "containers started"

step "waiting for the API through nginx ($API/health)"
api_ready=0
for _ in $(seq 1 120); do
  health=$(curl -s -m 5 "$API/health" || true)
  if printf '%s' "$health" | grep -q '"status":"ok"'; then api_ready=1; break; fi
  sleep 2
done
[ "$api_ready" = "1" ] || die "API not healthy within 240s"
pass "health ok (migrations applied, server up)"

# ------------------------------------------------------------ jellyfin side
step "starting the Jellyfin fixture on network $JF_NETWORK (alias $JF_ALIAS)"
JELLYFIN_FIXTURE_WORKDIR="$JF_WORK" "$FIXTURE" up \
  --network "$JF_NETWORK" --alias "$JF_ALIAS" --port "$JF_HOST_PORT" || die "fixture failed"
# The credentials file is shell-shaped (KEY=value lines); source it instead
# of grepping values out, so no secret-shaped pattern is ever typed into a
# command substitution (see scripts/e2e/README.md).
set -a
. "$JF_CRED"
set +a
JF_USER="$JELLYFIN_USER"
JF_PASSWORD="$JELLYFIN_PASSWORD"
JF_BASE="$JELLYFIN_BASE_URL"
if [ -z "$JF_USER" ] || [ -z "$JF_PASSWORD" ] || [ -z "$JF_BASE" ]; then
  die "fixture credentials file incomplete"
fi
pass "fixture ready (user $JF_USER, host port $JF_HOST_PORT)"

# ------------------------------------------------------------- mediarr login
step "logging into Mediarr as admin (through nginx)"
login_code=$(curl -s -m 10 -c "$COOKIES" -X POST "$API/auth/login" \
  -H 'Content-Type: application/json' \
  -d "{\"username\":\"admin\",\"password\":\"$ADMIN_PW\"}" -o /dev/null -w '%{http_code}')
[ "$login_code" = "200" ] || die "login failed with HTTP $login_code"
pass "session cookie established"

# --------------------------------------------- media server create (exchange)
# A new install uses the media folders and takes no media server (#646), so this
# one is made to look like an older one.
step "making the install one that uses a media server"
psql -c "update settings set value = value || '{\"source\": \"media_server\"}' where key = 'library.source'" >/dev/null \
  || die "could not set library.source"
pass "library.source = media_server"

step "creating the Jellyfin media server with username+password (exchange path)"
create_resp=$(curl -s -m 30 -b "$COOKIES" -X POST "$API/media-servers" \
  -H 'Content-Type: application/json' \
  -d "{\"name\":\"E2E Jellyfin\",\"type\":\"jellyfin\",\"url\":\"http://$JF_ALIAS:8096\",\"username\":\"$JF_USER\",\"password\":\"$JF_PASSWORD\"}" \
  -w '\n%{http_code}')
create_code=$(printf '%s' "$create_resp" | tail -1)
create_body=$(printf '%s' "$create_resp" | sed '$d')
[ "$create_code" = "201" ] || die "media-server create failed (HTTP $create_code): $create_body"
SERVER_ID=$(printf '%s' "$create_body" | json_field id)
[ -n "$SERVER_ID" ] || die "no server id in create response: $create_body"
pass "server created (id $SERVER_ID) — token exchange succeeded against real Jellyfin 12.x"

step "testing the connection (probe path)"
test_resp=$(curl -s -m 30 -b "$COOKIES" -X POST "$API/media-servers/$SERVER_ID/test")
test_ok=$(printf '%s' "$test_resp" | json_field ok)
if [ "$test_ok" != "true" ]; then
  die "connection test failed: $test_resp"
fi
pass "probe ok — server '$(printf '%s' "$test_resp" | json_field serverName)' version '$(printf '%s' "$test_resp" | json_field version)'"

# ---------------------------------------------------------------- first sync
step "triggering server-level sync"
sync_code=$(curl -s -m 15 -b "$COOKIES" -X POST "$API/media-servers/$SERVER_ID/sync" -o /dev/null -w '%{http_code}')
[ "$sync_code" = "202" ] || die "sync trigger failed with HTTP $sync_code"
pass "sync job queued (202)"

step "waiting for libraries to appear and settle"
MOVIE_LIB_ID="" SHOW_LIB_ID="" MOVIE_COUNT=0 SHOW_COUNT=0
libs_ready=0
for _ in $(seq 1 60); do
  libs=$(curl -s -m 10 -b "$COOKIES" "$API/libraries")
  lib_state=$(printf '%s' "$libs" | node -e '
let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
  let list; try{list=JSON.parse(s)}catch(e){console.log("FAIL|unparseable response");return}
  if(!Array.isArray(list)){console.log("FAIL|unexpected payload");return}
  const m=list.find(x=>x.name==="Movies"), sh=list.find(x=>x.name==="Shows");
  if(!m||!sh){console.log("WAIT|found "+list.length+" libraries: "+list.map(x=>x.name+"/"+x.syncState).join(", "));return}
  if(m.syncState!=="idle"||sh.syncState!=="idle"){console.log("WAIT|"+m.name+":"+m.syncState+" "+sh.name+":"+sh.syncState);return}
  const problems=[];
  if(m.contentType!=="movies")problems.push("Movies contentType="+m.contentType);
  if(m.moduleId!=="movies")problems.push("Movies moduleId="+m.moduleId);
  if(!(m.itemCount>=3))problems.push("Movies itemCount="+m.itemCount);
  if(m.lastError)problems.push("Movies lastError="+m.lastError);
  if(sh.contentType!=="tvshows")problems.push("Shows contentType="+sh.contentType);
  if(sh.moduleId!=="tv")problems.push("Shows moduleId="+sh.moduleId);
  if(!(sh.itemCount>=2))problems.push("Shows itemCount="+sh.itemCount);
  if(sh.lastError)problems.push("Shows lastError="+sh.lastError);
  if(problems.length){console.log("FAIL|"+problems.join("; "));return}
  console.log("READY|"+m.id+"|"+sh.id+"|"+m.itemCount+"|"+sh.itemCount);
})')
  case "$lib_state" in
    READY\|*)
      MOVIE_LIB_ID=$(printf '%s' "$lib_state" | cut -d'|' -f2)
      SHOW_LIB_ID=$(printf '%s' "$lib_state" | cut -d'|' -f3)
      MOVIE_COUNT=$(printf '%s' "$lib_state" | cut -d'|' -f4)
      SHOW_COUNT=$(printf '%s' "$lib_state" | cut -d'|' -f5)
      libs_ready=1
      break
      ;;
    FAIL\|*)
      die "library state wrong: ${lib_state#FAIL|}"
      ;;
  esac
  sleep 3
done
[ "$libs_ready" = "1" ] || die "libraries did not settle within 180s (last: $lib_state)"
pass "libraries synced: Movies itemCount=$MOVIE_COUNT (lib $MOVIE_LIB_ID), Shows itemCount=$SHOW_COUNT (lib $SHOW_LIB_ID)"

# ------------------------------------------------------------- postgres side
step "verifying rows directly in Postgres"
lib_rows=$(psql -c "SELECT name || '|' || content_type || '|' || coalesce(module_id,'-') || '|' || sync_state FROM media_libraries ORDER BY name;")
echo "$lib_rows" | grep -qx 'Movies|movies|movies|idle' || die "media_libraries Movies row wrong: $lib_rows"
echo "$lib_rows" | grep -qx 'Shows|tvshows|tv|idle' || die "media_libraries Shows row wrong: $lib_rows"
pass "media_libraries rows correct (mapping tvshows→tv, movies→movies)"

movie_titles=$(psql -c "SELECT count(*) FROM media_items i JOIN media_libraries l ON i.media_library_id=l.id WHERE l.name='Movies' AND i.title LIKE 'Sample Movie %';")
episode_titles=$(psql -c "SELECT count(*) FROM media_items i JOIN media_libraries l ON i.media_library_id=l.id WHERE l.name='Shows' AND i.title LIKE 'Sample Show S01E%';")
[ "$movie_titles" = "3" ] || die "expected 3 movie items, found $movie_titles"
[ "$episode_titles" = "2" ] || die "expected 2 episode items, found $episode_titles"
pass "media_items rows correct (3 movies, 2 episodes)"

# ----------------------------------------------------------- incremental test
step "incremental re-sync: adding a fourth movie"
JF_TOKEN=""
jf_auth() {
  curl -s -m 10 -X POST "$JF_BASE/Users/AuthenticateByName" \
    -H 'Content-Type: application/json' -H "Authorization: $DEV_HEADER" \
    -d "{\"Username\":\"$JF_USER\",\"Pw\":\"$JF_PASSWORD\"}" | json_field AccessToken
}
jf_authz() { echo "Authorization: $DEV_HEADER, Token=\"$1\""; }

JF_AUTHZ=$(jf_authz "$(jf_auth)")
JF_MOVIE_FOLDER=$(curl -s -m 10 "$JF_BASE/Library/VirtualFolders" -H "$JF_AUTHZ" |
  node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const f=JSON.parse(s).find(x=>x.Name==="Movies");console.log(f?f.ItemId:"")})')
[ -n "$JF_MOVIE_FOLDER" ] || die "Movies folder not found on Jellyfin"
jf_count() {
  curl -s -m 10 "$JF_BASE/Items?ParentId=$JF_MOVIE_FOLDER&Recursive=true&Limit=500" -H "$JF_AUTHZ" | json_field TotalRecordCount
}
JF_COUNT_BEFORE=$(jf_count)

# Snapshot business-column hashes of every existing item row (churn baseline).
snapshot_items() {
  psql -c "SELECT external_id || '|' || md5(concat_ws(chr(31), title, content_type, coalesce(year::text,''), coalesce(sort_title,''), coalesce(guid,''), coalesce(thumb_key,''), coalesce(added_at::text,''), coalesce(updated_at::text,''), coalesce(details::text,''))) FROM media_items ORDER BY external_id;" | sort
}
snapshot_items > "$E2E_WORK/before.txt"
before_rows=$(wc -l < "$E2E_WORK/before.txt" | tr -d ' ')

ffmpeg -hide_banner -loglevel error -y \
  -f lavfi -i "testsrc2=duration=5:size=512x384:rate=10" \
  -f lavfi -i "sine=frequency=990:duration=5" \
  -c:v libx264 -preset ultrafast -pix_fmt yuv420p -c:a aac -shortest \
  "$JF_WORK/media/movies/Sample Movie Four (2024).mp4"
pass "added 'Sample Movie Four (2024).mp4' to the fixture media tree"

curl -s -m 15 -X POST "$JF_BASE/Library/Refresh" -H "$JF_AUTHZ" -o /dev/null
jf_seen=0
for _ in $(seq 1 40); do
  sleep 3
  now=$(jf_count)
  if [ "${now:-0}" -gt "${JF_COUNT_BEFORE:-0}" ] 2>/dev/null; then jf_seen=1; break; fi
done
[ "$jf_seen" = "1" ] || die "Jellyfin did not pick up the new file within 120s"
pass "Jellyfin rescanned (item count $JF_COUNT_BEFORE → $(jf_count))"

lib_sync_code=$(curl -s -m 15 -b "$COOKIES" -X POST "$API/libraries/$MOVIE_LIB_ID/sync" -o /dev/null -w '%{http_code}')
[ "$lib_sync_code" = "202" ] || die "library-level sync trigger failed with HTTP $lib_sync_code"
propagated=0
for _ in $(seq 1 40); do
  sleep 3
  libs=$(curl -s -m 10 -b "$COOKIES" "$API/libraries")
  mcount=$(printf '%s' "$libs" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const m=JSON.parse(s).find(x=>x.name==="Movies");console.log(m?m.itemCount:-1)})')
  mstate=$(printf '%s' "$libs" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const m=JSON.parse(s).find(x=>x.name==="Movies");console.log(m?m.syncState:"?")})')
  if [ "$mstate" = "idle" ] && [ "$mcount" -gt "$MOVIE_COUNT" ] 2>/dev/null; then propagated=1; break; fi
done
[ "$propagated" = "1" ] || die "Mediarr did not propagate the new item within 120s (last: state=$mstate count=$mcount)"
pass "Mediarr re-sync propagated the new item (itemCount $MOVIE_COUNT → $mcount)"

new_title_rows=$(psql -c "SELECT count(*) FROM media_items WHERE title LIKE 'Sample Movie Four%';")
[ "$new_title_rows" = "1" ] || die "new movie item not found in Postgres (count=$new_title_rows)"
snapshot_items > "$E2E_WORK/after.txt"
changed=$(comm -13 "$E2E_WORK/before.txt" "$E2E_WORK/after.txt" | wc -l | tr -d ' ')
vanished=$(comm -23 "$E2E_WORK/before.txt" "$E2E_WORK/after.txt" | wc -l | tr -d ' ')
if [ "$vanished" != "0" ]; then
  echo "   rows that churned or vanished:" >&2
  comm -23 "$E2E_WORK/before.txt" "$E2E_WORK/after.txt" | head -10 >&2
  die "$vanished previously-synced rows churned or vanished (re-sync must not touch unchanged rows)"
fi
if [ "$changed" != "1" ]; then
  echo "   rows added or changed:" >&2
  comm -13 "$E2E_WORK/before.txt" "$E2E_WORK/after.txt" | head -10 >&2
  die "expected exactly 1 new row, saw $changed changed rows"
fi
pass "re-sync was incremental: 1 new row, $before_rows existing rows byte-identical"

echo
echo "=================================================="
echo " library-sync E2E: ALL CHECKS PASSED"
echo "   - credential exchange + probe against real Jellyfin"
echo "   - server- and library-level sync through the API"
echo "   - module mapping + rows in Postgres"
echo "   - incremental re-sync with zero churn"
echo "=================================================="