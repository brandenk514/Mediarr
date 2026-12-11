#!/usr/bin/env bash
#
# check-codeql.sh — validate CodeQL workflow + config wiring before push (issue #93).
#
# PR #91's `analyze` check failed across ~4 pushes on two non-obvious rules of
# github/codeql-action/init:
#
#   - `config` takes inline YAML *content*; `config-file` takes a *path*.
#     Passing a path through `config:` makes init parse the filename as a
#     YAML scalar and crash ("Cannot create property 'queries' on string
#     '<file>'").
#   - A config file that no step references is silently dead: its
#     paths-ignore and query exclusions do nothing.
#
# Inline `// codeql[js/...]` comments do not suppress alerts and query-filters
# have no path scoping, so a config file's `paths-ignore` is the only
# per-file exclusion mechanism — and it is easy to wire wrong.
#
# Checks:
#   1. Workflow wiring — `config:` never holds a path; `config-file:` must
#      exist; a root CodeQL config referenced by nothing fails.
#   2. Config content — top-level keys must come from the documented set
#      (typo guard); `queries` entries must carry `uses:`; `paths-ignore`
#      entries must be non-empty and quote their globs.
#   3. Real-toolchain expansion — when the `codeql` CLI is installed, every
#      `paths-ignore` entry must actually exclude files (`codeql resolve
#      files`), and plain-path entries must be gone from the resolved set.
#      Skipped with a warning when the CLI is absent.
#
# Usage: bash scripts/check-codeql.sh   (wired into scripts/git-hooks/pre-push)
set -uo pipefail

repo="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"
cd "$repo" || exit 1

WF=".github/workflows/codeql.yml"
failures=0

fail() { echo "check-codeql: FAIL: $*" >&2; failures=$((failures + 1)); }
ok() { echo "   PASS: $*"; }

echo "== check-codeql =="

# ------------------------------------------------------------- 1. wiring
if [ ! -f "$WF" ]; then
  echo "   no CodeQL workflow at $WF — nothing to check"
  exit 0
fi

input_value() {
  # First value of the given YAML key in the workflow. The workflow is small
  # and single-job, so a global grep is sufficient; a block scalar yields
  # '|' and is never path-like.
  grep -E "^[[:space:]]*$1:[[:space:]]" "$WF" | head -n1 |
    sed -E "s|^[[:space:]]*$1:[[:space:]]*||; s|^[\"']||; s|[\"']$||; s|[[:space:]]+$||"
}

config_value="$(input_value config)"
config_file_value="$(input_value config-file)"

case "$config_value" in
*.yml | *.yaml)
  fail "the 'config' input takes inline YAML content, not a path — move '$config_value' to 'config-file:' (passing a path through 'config:' is what crashed PR #91's analyze run)"
  ;;
esac

if [ -n "$config_file_value" ] && [ ! -f "$config_file_value" ]; then
  fail "config-file '$config_file_value' does not exist at the repo root"
fi

referenced=""
[ -n "$config_value" ] && referenced=1
[ -n "$config_file_value" ] && referenced=1
for candidate in codeql-config.yml codeql-config.yaml .github/codeql/config.yml; do
  if [ -f "$candidate" ] && [ -z "$referenced" ]; then
    fail "$candidate exists but the CodeQL workflow references no config — its paths-ignore and query exclusions would silently do nothing; wire it with 'config-file: $candidate'"
  fi
done
if [ -z "$config_value" ] && [ -z "$config_file_value" ]; then
  ok "workflow wiring: no config inputs (defaults apply)"
else
  ok "workflow wiring: config inputs are path/shape-valid"
fi

# ---------------------------------------------------- 2. config content
CFG="$config_file_value"
if [ -z "$CFG" ]; then
  for candidate in codeql-config.yml codeql-config.yaml; do
    if [ -f "$candidate" ]; then
      CFG="$candidate"
      break
    fi
  done
fi

if [ -n "$CFG" ] && [ -f "$CFG" ]; then
  # Top-level keys (no leading whitespace) must come from the documented
  # set — a typo'd key like 'path-ignore' would silently do nothing.
  unknown_keys="$(grep -E '^[A-Za-z][A-Za-z-]*:' "$CFG" | sed -E 's/:.*$//' |
    grep -vxE 'name|queries|packs|disable-default-queries|query-filters|query-groups|threat-models|paths|paths-ignore|severity|security-severity|precision|internal|extractor|cleanup' || true)"
  if [ -n "$unknown_keys" ]; then
    fail "$CFG has top-level key(s) outside the documented set: $(echo "$unknown_keys" | tr '\n' ' ')— typo? Documented keys: name, queries, packs, disable-default-queries, query-filters, query-groups, threat-models, paths, paths-ignore, severity, security-severity, precision, internal, extractor, cleanup"
  else
    ok "$CFG top-level keys are all documented"
  fi

  # 'queries' must be a list of {uses: ...} mappings, not a scalar.
  if grep -qE '^queries:' "$CFG"; then
    if grep -qE '^queries:[[:space:]]*[^[:space:]]' "$CFG"; then
      fail "$CFG: 'queries' must be a list of {uses: ...} entries, not a scalar value"
    fi
    bad_queries="$(awk '/^queries:/{inq=1;next} inq&&/^[A-Za-z]/{inq=0} inq&&/^[[:space:]]*-/{if($0!~/uses:/)print}' "$CFG")"
    if [ -n "$bad_queries" ]; then
      fail "$CFG: every 'queries' entry must be a mapping with a 'uses:' key"
    else
      ok "$CFG 'queries' entries use 'uses:'"
    fi
  fi

  # 'paths-ignore' entries must be non-empty; globs must be quoted (a
  # leading * is a YAML alias, and the docs require quoting * patterns).
  if grep -qE '^paths-ignore:' "$CFG"; then
    ignore_entries="$(awk '/^paths-ignore:/{inp=1;next} inp&&/^[A-Za-z]/{inp=0} inp&&/^[[:space:]]*-/{sub(/^[[:space:]]*-[[:space:]]*/,"");print}' "$CFG")"
    entry_problems=""
    while IFS= read -r entry; do
      if [ -z "$entry" ]; then
        entry_problems="${entry_problems}empty-entry "
        continue
      fi
      if printf '%s' "$entry" | grep -q '[*]'; then
        first_char="$(printf '%s' "$entry" | cut -c1)"
        if [ "$first_char" != '"' ] && [ "$first_char" != "'" ]; then
          entry_problems="${entry_problems}unquoted-glob($entry) "
        fi
      fi
    done <<<"$ignore_entries"
    if [ -n "$entry_problems" ]; then
      fail "$CFG paths-ignore problems: $entry_problems— entries must be non-empty, and patterns containing * must be quoted"
    else
      ok "$CFG 'paths-ignore' entries are well-formed"
    fi
  fi
fi

# --------------------------------------------- 3. CLI expansion check
if command -v codeql >/dev/null 2>&1; then
  baseline="$(codeql resolve files . 2>/dev/null | wc -l | tr -d '[:space:]')"
  if [ -z "$CFG" ] || [ ! -f "$CFG" ]; then
    ok "codeql CLI present; no config file to expand"
  else
    ignore_globs="$(awk '/^paths-ignore:/{inp=1;next} inp&&/^[A-Za-z]/{inp=0} inp&&/^[[:space:]]*-/{sub(/^[[:space:]]*-[[:space:]]*/,"");print}' "$CFG" |
      sed -E 's/^["'"'"']//; s/["'"'"']$//')"
    checked=0
    loop_failed=0
    while IFS= read -r glob; do
      [ -z "$glob" ] && continue
      # stdout only — the CLI's stderr warnings must not pollute the file list.
      if ! resolved="$(codeql resolve files --exclude "$glob" . 2>/dev/null)"; then
        err="$(codeql resolve files --exclude "$glob" . 2>&1 >/dev/null | tail -n 3)"
        fail "the codeql CLI rejected paths-ignore entry '$glob': $err"
        loop_failed=1
        continue
      fi
      count="$(printf '%s\n' "$resolved" | wc -l | tr -d '[:space:]')"
      case "$glob" in
      *'*'*)
        if [ "$count" -ge "$baseline" ]; then
          fail "paths-ignore entry '$glob' excludes nothing (baseline $baseline files, with-exclude $count) — typo or dead entry?"
          loop_failed=1
        fi
        ;;
      *)
        # A plain path must be absent from the resolved set: no output line
        # may end with "/<glob>" (suffix match, not regex — paths contain dots).
        if printf '%s\n' "$resolved" | awk -v p="$glob" '
          { n = length($0); m = length(p)
            if (n == m && $0 == p) found = 1
            else if (n >= m + 1 && substr($0, n - m, m) == p && substr($0, n - m - 1, 1) == "/") found = 1 }
          END { exit found ? 0 : 1 }'; then
          fail "paths-ignore entry '$glob' did not exclude the file — the codeql CLI still resolves it"
          loop_failed=1
        elif [ "$count" -ge "$baseline" ]; then
          fail "paths-ignore entry '$glob' excludes nothing (baseline $baseline files, with-exclude $count)"
          loop_failed=1
        fi
        ;;
      esac
      checked=$((checked + 1))
    done <<<"$ignore_globs"
    if [ "$checked" -gt 0 ] && [ "$loop_failed" -eq 0 ]; then
      ok "all $checked paths-ignore entries verified against the codeql CLI (baseline $baseline files)"
    elif [ "$checked" -eq 0 ]; then
      ok "codeql CLI present; no paths-ignore entries to verify"
    fi
  fi
else
  echo "   SKIP: codeql CLI not installed — expansion check skipped; the structural checks above still ran"
fi

echo
if [ "$failures" -gt 0 ]; then
  echo "check-codeql: FAILED ($failures problem(s)) — fix before pushing CodeQL workflow/config changes."
  exit 1
fi
echo "check-codeql: PASSED"
exit 0