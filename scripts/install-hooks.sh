#!/usr/bin/env bash
#
# One-time per-clone setup: points git at scripts/git-hooks so the pre-push
# gate runs for every contributor, not just AI-assisted sessions.
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"
git config core.hooksPath scripts/git-hooks
chmod +x scripts/git-hooks/pre-push scripts/ci-preflight.sh scripts/push-gate.sh
echo "Installed git hooks (core.hooksPath=scripts/git-hooks)."
echo "Every \`git push\` now runs scripts/ci-preflight.sh first."