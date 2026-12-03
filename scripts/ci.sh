#!/bin/bash
#
# Install, typecheck, and test one package the way CI does.
#
# Usage:
#   scripts/ci.sh <package-dir>    e.g. scripts/ci.sh bb-plugin-pr-sweep
#   scripts/ci.sh --list           print every package with a test script that
#                                  is not retired, as JSON
#
# Every package is an npm workspace of the root, so one `npm ci` there installs
# all of them, the shared libraries linked in place. The steps after that
# follow AGENTS.md: tsc, then tests.

set -euo pipefail

DIR="$( cd "$( dirname "${BASH_SOURCE[0]}" )/.." && pwd )"

if [ "${1:-}" = "--list" ]; then
  # The root lists its workspaces by name, because Dependabot does not expand
  # a glob such as `bb-plugin-*` and would write a lockfile without them. So a
  # package directory missing from that list fails here, before every job.
  missing="$(for pkg in "$DIR"/*/package.json; do
    name="$(basename "$(dirname "$pkg")")"
    jq -e --arg name "$name" '.workspaces | index($name)' "$DIR/package.json" >/dev/null || echo "$name"
  done)"
  if [ -n "$missing" ]; then
    echo "Add to \"workspaces\" in the root package.json: $(echo $missing)" >&2
    exit 1
  fi
  # Every package is MIT licensed, with a LICENSE file beside its
  # package.json and "license": "MIT" in it, so a new plugin fails here too.
  unlicensed="$(for pkg in "$DIR"/*/package.json; do
    dir="$(dirname "$pkg")"
    if ! cmp -s "$DIR/LICENSE" "$dir/LICENSE" || ! jq -e '.license == "MIT"' "$pkg" >/dev/null; then
      basename "$dir"
    fi
  done)"
  if [ -n "$unlicensed" ]; then
    echo "Copy LICENSE from the root and set \"license\": \"MIT\" in: $(echo $unlicensed)" >&2
    exit 1
  fi
  for pkg in "$DIR"/*/package.json; do
    jq -e '.scripts.test' "$pkg" >/dev/null 2>&1 || continue
    # A retired plugin is no longer installed anywhere, so its tests guard
    # nothing, and keeping them green would tie the live plugins to its code.
    jq -e '.bbPlugins.status == "retired"' "$pkg" >/dev/null 2>&1 && continue
    basename "$(dirname "$pkg")"
  done | jq -R . | jq -sc .
  exit 0
fi

[ -n "${1:-}" ] && [ -f "$DIR/$1/package.json" ] || {
  echo "usage: scripts/ci.sh <package-dir> | --list" >&2
  exit 2
}

echo "::group::npm ci"
(cd "$DIR" && npm ci --no-audit --no-fund)
echo "::endgroup::"

cd "$DIR/$1"
npx --no -- tsc --noEmit -p tsconfig.json
npm test
