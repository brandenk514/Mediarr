#!/usr/bin/env bash
#
# Runs every gate CI runs, locally, and reports ALL failures in one pass
# instead of stopping at the first one. This is what the push gate runs.
set -uo pipefail

cd "$(dirname "$0")/.."

failures=0

run_step() {
  local name="$1"
  shift
  echo "── $name ──"
  if "$@"; then
    echo "✓ $name passed"
  else
    echo "✗ $name FAILED"
    failures=$((failures + 1))
  fi
}

run_step "lint" npm run lint
run_step "translations" npm run check:translations
run_step "build" npm run build
run_step "typecheck" npm run typecheck
run_step "test" npm test
run_step "prod-audit" npm audit --omit=dev --audit-level=high

echo
if [ "$failures" -gt 0 ]; then
  echo "Preflight FAILED: $failures step(s) did not pass."
  echo "Fix these before pushing — CI would reject this commit too."
  exit 1
fi

echo "Preflight passed: all gates green."