#!/usr/bin/env bash
# Packs the extension. The release sets VERSION; without it, the package is a copy for development like the folder.
# With --store for the Chrome Web Store: without the key, as the store has its own.
set -euo pipefail
cd "$(dirname "$0")/.."
VERSION="${VERSION:-}"
if [ -n "$VERSION" ] && ! [[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "Not a version: $VERSION" >&2
  exit 1
fi
OUT="$PWD/dist/stream-player-extension-${VERSION:-dev}.zip"
EDIT=()
[ -n "$VERSION" ] && EDIT+=(-e "s/^  \"version\": .*/  \"version\": \"$VERSION\",/" -e '/^  "version_name": /d')
if [ "${1:-}" = "--store" ]; then
  OUT="${OUT%.zip}-store.zip"
  EDIT+=(-e '/^  "key": /d')
fi
mkdir -p dist
rm -f "$OUT"
(cd extension && zip -qrX "$OUT" . -x '.*' '*/.*')
if [ "${#EDIT[@]}" -gt 0 ]; then
  WORK="$(mktemp -d "${TMPDIR:-/tmp}/package.XXXXXX")"
  trap 'rm -r "$WORK"' EXIT
  sed "${EDIT[@]}" extension/manifest.json > "$WORK/manifest.json"
  (cd "$WORK" && zip -qX "$OUT" manifest.json)
fi
echo "$OUT"
