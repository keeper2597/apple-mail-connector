#!/usr/bin/env bash
# Build the Claude desktop extension (.mcpb, a zip) and print its SHA-256.
#
#   scripts/fork/package.sh [--allow-dirty] [output file]
#
# The same commit always gives the same bytes, so anyone can rebuild a release and
# compare hashes. Publishing is done by hand.
set -euo pipefail
cd "$(dirname "$0")/../.."

allow_dirty=
if [ "${1:-}" = "--allow-dirty" ]; then
  allow_dirty=1
  shift
fi

if [ -z "$allow_dirty" ] && [ -n "$(git status --porcelain)" ]; then
  echo "Commit or remove these first, so the package matches a commit:" >&2
  git status --short >&2
  exit 1
fi

version=$(node -p 'require("./scripts/fork/extension/manifest.json").version')
out=${1:-dist/apple-mail-connector-$version.mcpb}
mkdir -p "$(dirname "$out")"
out="$(cd "$(dirname "$out")" && pwd)/$(basename "$out")"

stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
mkdir "$stage/build"
cp build/index.js "$stage/build/"
cp LICENSE scripts/fork/extension/manifest.json scripts/fork/extension/start.mjs "$stage/"
# The server reads its version from here, and "type" makes Node load it as a module.
printf '{ "name": "apple-mail-connector", "version": "%s", "type": "module", "private": true }\n' \
  "$version" >"$stage/package.json"

# Fixed times, modes and order keep the hash the same between builds.
export TZ=UTC
find "$stage" -type f -exec chmod 644 {} +
find "$stage" -type f -exec touch -t 202001010000 {} +
rm -f "$out"
(cd "$stage" && zip -q -X -D "$out" LICENSE build/index.js manifest.json package.json start.mjs)

echo "$out"
echo "version $version, commit $(git rev-parse HEAD)${allow_dirty:+ (uncommitted changes allowed)}"
echo "SHA-256 $(shasum -a 256 "$out" | cut -d' ' -f1)"
