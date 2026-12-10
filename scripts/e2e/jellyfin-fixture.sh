#!/usr/bin/env bash
#
# jellyfin-fixture.sh — real-Jellyfin test fixture for Mediarr E2E (issue #64).
#
# Starts a version-pinned Jellyfin container with a small generated media
# tree, automates the first-run wizard over its REST API, creates Movies and
# Shows libraries, and waits for the library scan to finish. Used by
# library-sync-e2e.sh to prove #20's done-when against a real media server;
# runnable standalone for manual testing.
#
# Usage:
#   scripts/e2e/jellyfin-fixture.sh up [--network NAME] [--alias NAME] [--port N]
#   scripts/e2e/jellyfin-fixture.sh down
#
# `up` is always fresh: it removes any previous container, config volume and
# media tree first, because the first-run wizard is one-shot per config
# volume. `--network`/`--alias` attach the container to an existing Docker
# network (e.g. a compose project's) so other containers can reach it by the
# alias; `--port` additionally publishes it on 127.0.0.1 for host-side calls.
#
# Environment overrides:
#   JELLYFIN_IMAGE              default jellyfin/jellyfin:12.4 — version-
#                               pinned, never :latest, for reproducibility
#   JELLYFIN_FIXTURE_WORKDIR    default /tmp/mediarr-jf-e2e (media tree and
#                               the credentials handoff file live here)
#   JELLYFIN_FIXTURE_CONTAINER  default mediarr-e2e-jellyfin
#   JELLYFIN_FIXTURE_VOLUME     default mediarr-e2e-jf-config
#   JELLYFIN_FIXTURE_HOST_PORT  default 8098 (overridden by --port)
#
# Requirements: docker, ffmpeg, curl, node.
#
# Jellyfin 12.x auth notes (verified against 12.4 while building this):
#   - device identity goes in the standard `Authorization` header in the
#     `MediaBrowser Client="…", …` form; without it, authentication throws.
#   - the login body field is `Pw`, not `Password`.
#   - API calls authenticate with `Token="…"` inside that same header; the
#     legacy `X-Emby-Token` header is rejected.
#   - library creation takes query parameters (name, collectionType), and
#     media paths are added via a separate endpoint.
set -euo pipefail
export LC_ALL=C

JELLYFIN_IMAGE="${JELLYFIN_IMAGE:-jellyfin/jellyfin:12.4}"
WORK_DIR="${JELLYFIN_FIXTURE_WORKDIR:-/tmp/mediarr-jf-e2e}"
CONTAINER="${JELLYFIN_FIXTURE_CONTAINER:-mediarr-e2e-jellyfin}"
CONFIG_VOLUME="${JELLYFIN_FIXTURE_VOLUME:-mediarr-e2e-jf-config}"
CRED_FILE="$WORK_DIR/credentials"
JF_USER="mediarr-e2e"
MEDIA_MOUNT="/data/media"
HOST_PORT="${JELLYFIN_FIXTURE_HOST_PORT:-8098}"
NETWORK=""
ALIAS=""
DEV_HEADER='MediaBrowser Client="Mediarr", Device="Mediarr Fixture", DeviceId="mediarr-jf-fixture", Version="0.1.0"'

die() { echo "jellyfin-fixture: $*" >&2; exit 1; }

# Read one top-level string field from JSON on stdin.
json_field() {
  node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const v=JSON.parse(s);const x=v[process.argv[1]];console.log(x===undefined||x===null?"":String(x))}catch{console.log("")}})' "$1"
}

require_tools() {
  for tool in docker ffmpeg curl node; do
    command -v "$tool" >/dev/null 2>&1 || die "missing required tool: $tool"
  done
  docker info >/dev/null 2>&1 || die "docker daemon not reachable"
}

generate_media() {
  local dir="$WORK_DIR/media"
  rm -rf "$dir"
  mkdir -p "$dir/movies" "$dir/shows/Sample Show (2021)/Season 01"
  # Tiny generated clips: distinct sizes/durations/tones keep the files
  # distinguishable to the media server without needing real media.
  make_clip() { # <path> <seconds> <WxH> <tone Hz>
    ffmpeg -hide_banner -loglevel error -y \
      -f lavfi -i "testsrc2=duration=$2:size=$3:rate=10" \
      -f lavfi -i "sine=frequency=$4:duration=$2" \
      -c:v libx264 -preset ultrafast -pix_fmt yuv420p -c:a aac -shortest "$1"
  }
  make_clip "$dir/movies/Sample Movie One (2020).mp4" 5 640x480 440
  make_clip "$dir/movies/Sample Movie Two (2022).mp4" 4 320x240 550
  make_clip "$dir/movies/Sample Movie Three (2023).mp4" 6 480x360 660
  make_clip "$dir/shows/Sample Show (2021)/Season 01/Sample Show S01E01.mkv" 8 640x480 770
  make_clip "$dir/shows/Sample Show (2021)/Season 01/Sample Show S01E02.mkv" 8 640x480 880
  echo "generated sample media tree in $dir"
}

cmd_up() {
  require_tools
  # Fresh start: the first-run wizard and its one-shot password are bound to
  # the config volume, so every `up` begins from nothing.
  docker rm -f "$CONTAINER" >/dev/null 2>&1 || true
  docker volume rm "$CONFIG_VOLUME" >/dev/null 2>&1 || true
  rm -rf "$WORK_DIR"
  mkdir -p "$WORK_DIR"

  generate_media

  local run_args=(run -d --name "$CONTAINER"
    -v "$CONFIG_VOLUME:/config"
    -v "$WORK_DIR/media:$MEDIA_MOUNT:ro"
    -p "127.0.0.1:$HOST_PORT:8096")
  if [ -n "$NETWORK" ]; then
    run_args+=(--network "$NETWORK")
    if [ -n "$ALIAS" ]; then
      run_args+=(--network-alias "$ALIAS")
    fi
  fi
  docker "${run_args[@]}" "$JELLYFIN_IMAGE" >/dev/null
  local B="http://127.0.0.1:$HOST_PORT"
  echo "started $CONTAINER ($JELLYFIN_IMAGE) at $B"

  # Wait for full initialization: /Startup/User only answers 200 once the
  # user manager is up (it also triggers first-run initialization). During
  # early boot the server answers other endpoints while still 503-ing here.
  echo "waiting for Jellyfin initialization…"
  local i code=""
  for i in $(seq 1 90); do
    code=$(curl -s -m 3 -o /dev/null -w '%{http_code}' "$B/Startup/User" || true)
    [ "$code" = "200" ] && break
    sleep 2
  done
  [ "$code" = "200" ] || die "Jellyfin did not initialize within 180s (docker logs $CONTAINER)"

  # First-run automation: set the one-shot admin user, then close the wizard.
  local pw
  pw=$(uuidgen | tr -d '-' | tr 'A-Z' 'a-z' | cut -c1-24)
  local c1 c2
  c1=$(curl -s -m 10 -X POST "$B/Startup/User" -H 'Content-Type: application/json' \
    -d "{\"Name\":\"$JF_USER\",\"Password\":\"$pw\"}" -o /dev/null -w '%{http_code}')
  [ "$c1" = "204" ] || die "Startup/User failed with HTTP $c1"
  c2=$(curl -s -m 10 -X POST "$B/Startup/Complete" -o /dev/null -w '%{http_code}')
  [ "$c2" = "204" ] || die "Startup/Complete failed with HTTP $c2"

  # Hand the credential to the E2E runner without ever echoing it.
  (
    umask 077
    {
      echo "JELLYFIN_USER=$JF_USER"
      echo "JELLYFIN_PASSWORD=$pw"
      echo "JELLYFIN_BASE_URL=$B"
    } > "$CRED_FILE"
  )

  # Authenticate: device identity in Authorization, password field is Pw.
  local auth token=""
  auth=$(curl -s -m 10 -X POST "$B/Users/AuthenticateByName" \
    -H 'Content-Type: application/json' -H "Authorization: $DEV_HEADER" \
    -d "{\"Username\":\"$JF_USER\",\"Pw\":\"$pw\"}" || true)
  token=$(printf '%s' "$auth" | json_field AccessToken)
  [ -n "$token" ] || die "authentication failed: $(printf '%s' "$auth" | head -c 200)"
  local authz="Authorization: $DEV_HEADER, Token=\"$token\""
  echo "authenticated as $JF_USER"

  # Create the two libraries (query-parameter style in 12.x) and their paths.
  local code name type path
  for spec in "Movies:movies:$MEDIA_MOUNT/movies" "Shows:tvshows:$MEDIA_MOUNT/shows"; do
    name="${spec%%:*}"; path="${spec##*:}"; type="${spec#*:}"; type="${type%%:*}"
    code=$(curl -s -m 10 -X POST "$B/Library/VirtualFolders?name=$name&collectionType=$type&refreshLibrary=false" \
      -H 'Content-Type: application/json' -H "$authz" -d '{}' -o /dev/null -w '%{http_code}')
    [ "$code" = "204" ] || die "creating library $name failed with HTTP $code"
    code=$(curl -s -m 10 -X POST "$B/Library/VirtualFolders/Paths?refreshLibrary=false" \
      -H 'Content-Type: application/json' -H "$authz" \
      -d "{\"Name\":\"$name\",\"Path\":\"$path\"}" -o /dev/null -w '%{http_code}')
    [ "$code" = "204" ] || die "adding media path to $name failed with HTTP $code"
  done

  echo "triggering library scan…"
  curl -s -m 15 -X POST "$B/Library/Refresh" -H "$authz" -o /dev/null

  # Wait for the scan: the recursive /Items count includes container items
  # (folder/series/season), so threshold below the observed 4/5.
  local vf movie_id show_id m s
  vf=$(curl -s -m 10 "$B/Library/VirtualFolders" -H "$authz" || true)
  movie_id=$(printf '%s' "$vf" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const f=JSON.parse(s).find(x=>x.Name==="Movies");console.log(f?f.ItemId:"")})')
  show_id=$(printf '%s' "$vf" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const f=JSON.parse(s).find(x=>x.Name==="Shows");console.log(f?f.ItemId:"")})')
  [ -n "$movie_id" ] && [ -n "$show_id" ] || die "library folders not found after creation"
  for i in $(seq 1 60); do
    sleep 3
    m=$(curl -s -m 10 "$B/Items?ParentId=$movie_id&Recursive=true&Limit=500" -H "$authz" | json_field TotalRecordCount)
    s=$(curl -s -m 10 "$B/Items?ParentId=$show_id&Recursive=true&Limit=500" -H "$authz" | json_field TotalRecordCount)
    if [ "${m:-0}" -ge 3 ] && [ "${s:-0}" -ge 4 ] 2>/dev/null; then
      echo "scan complete: Movies=$m items, Shows=$s items (container items included)"
      echo
      echo "fixture ready:"
      echo "  container: $CONTAINER (image $JELLYFIN_IMAGE)"
      echo "  host URL:  $B"
      if [ -n "$NETWORK" ]; then
        echo "  network:   $NETWORK (alias: ${ALIAS:-none})"
      fi
      echo "  user:      $JF_USER"
      echo "  credentials file: $CRED_FILE"
      return 0
    fi
  done
  die "library scan did not finish within 180s (last counts: Movies=${m:-?}, Shows=${s:-?})"
}

cmd_down() {
  docker rm -f "$CONTAINER" >/dev/null 2>&1 || true
  docker volume rm "$CONFIG_VOLUME" >/dev/null 2>&1 || true
  rm -rf "$WORK_DIR"
  echo "fixture removed (container, volume, workdir)"
}

case "${1:-}" in
  up)
    shift
    while [ $# -gt 0 ]; do
      case "$1" in
        --network) NETWORK="${2:?--network needs a value}"; shift 2 ;;
        --alias) ALIAS="${2:?--alias needs a value}"; shift 2 ;;
        --port) HOST_PORT="${2:?--port needs a value}"; shift 2 ;;
        *) die "unknown option: $1" ;;
      esac
    done
    cmd_up
    ;;
  down)
    cmd_down
    ;;
  *)
    die "usage: jellyfin-fixture.sh up [--network NAME] [--alias NAME] [--port N] | down"
    ;;
esac