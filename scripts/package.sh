#!/usr/bin/env bash
# Packs the extension. The release sets VERSION; without it, the package is a copy for development like the folder.
# With --store for the Chrome Web Store: without the key, as the store has its own, and without what is for YouTube. Those lines of the
# scripts are between "Not in the store: begin" and "Not in the store: end".
set -euo pipefail
cd "$(dirname "$0")/.."
VERSION="${VERSION:-}"
if [ -n "$VERSION" ] && ! [[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "Not a version: $VERSION" >&2
  exit 1
fi
OUT="$PWD/dist/stream-player-extension-${VERSION:-dev}.zip"
EDIT=()
CUT=()
[ -n "$VERSION" ] && EDIT+=(-e "s/^  \"version\": .*/  \"version\": \"$VERSION\",/" -e '/^  "version_name": /d')
if [ "${1:-}" = "--store" ]; then
  OUT="${OUT%.zip}-store.zip"
  EDIT+=(-e '/^  "key": /d' -e '/youtube\.com\/embed/d' -e 's/"all_frames": false },$/"all_frames": false }/')
  CUT=(-e '/\/\/ Not in the store: begin/,/\/\/ Not in the store: end/d')
fi
mkdir -p dist
rm -f "$OUT"
(cd extension && zip -qrX "$OUT" . -x '.*' '*/.*')
if [ "${#EDIT[@]}" -gt 0 ]; then
  WORK="$(mktemp -d "${TMPDIR:-/tmp}/package.XXXXXX")"
  trap 'rm -r "$WORK"' EXIT
  sed "${EDIT[@]}" extension/manifest.json > "$WORK/manifest.json"
  if [ "${#CUT[@]}" -gt 0 ]; then
    (cd extension && grep -l "// Not in the store: begin" ./*.js) | while read -r FILE; do
      sed "${CUT[@]}" "extension/$FILE" > "$WORK/$FILE"
    done
  fi
  (cd "$WORK" && zip -qX "$OUT" ./*)
fi
echo "$OUT"
