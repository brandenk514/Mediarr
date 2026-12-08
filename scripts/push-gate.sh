#!/usr/bin/env bash
#
# PreToolUse hook for Qwen Code (see .qwen/settings.json): intercepts Bash
# tool calls, and when the command is a `git push`, runs the local preflight
# (the same gates CI runs) and blocks the push unless everything passes.
#
# Exit 2 = block the tool call and feed stderr back to the model.
set -uo pipefail

input="$(cat 2>/dev/null || true)"

# Only gate git push commands; let everything else through untouched.
if ! printf '%s' "$input" | grep -qE 'git ([^|&;]* )?push'; then
  exit 0
fi

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(git -C "$script_dir/.." rev-parse --show-toplevel 2>/dev/null || true)"
if [ -z "$repo" ]; then
  # Not inside a git checkout; nothing to gate.
  exit 0
fi

log="$(mktemp)"
if "$repo/scripts/ci-preflight.sh" >"$log" 2>&1; then
  rm -f "$log"
  exit 0
fi

{
  echo "BLOCKED: git push rejected — the local preflight (the same gates CI runs) failed."
  echo "Fix the issues below, re-run scripts/ci-preflight.sh until it passes, then push again."
  echo "--- preflight output (tail) ---"
  tail -n 60 "$log"
} >&2
rm -f "$log"
exit 2