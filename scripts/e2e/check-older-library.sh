#!/usr/bin/env bash
# For CI's upgrade-path job: what has become of older-library.sql after an update.
# Usage: check-older-library.sh <address of the server> <username> <password> <step>
# where <step> is what GET /api/v1/library-match has to answer: match or review.
set -euo pipefail
api="$1/api/v1"
cookies=$(mktemp)
trap 'rm -f "$cookies"' EXIT

curl -fsS -o /dev/null -c "$cookies" -X POST -H 'content-type: application/json' \
  -d "{\"username\":\"$2\",\"password\":\"$3\"}" "$api/auth/login"
step=$(curl -fsS -b "$cookies" "$api/library-match" | jq -r .step)
if [ "$step" != "$4" ]; then
  echo "::error::The library is at the step '$step' instead of '$4'"
  exit 1
fi
movies=$(curl -fsS -b "$cookies" "$api/modules/movies/library" | jq -c '[.movies[] | [.title, .id[-1:]]] | sort')
if [ "$movies" != '[["Metropolis","2"],["Nosferatu","1"]]' ]; then
  echo "::error::The titles did not survive the update: $movies"
  exit 1
fi
# A library that was not matched yet must not look as if its files were lost.
missing=$(curl -fsS -b "$cookies" "$api/modules/movies/missing" | jq '.movies | length')
if [ "$step" = match ] && [ "$missing" != 0 ]; then
  echo "::error::$missing titles count as missing before the library was matched"
  exit 1
fi
echo "older library ok: step $step, both titles are there, $missing missing"
