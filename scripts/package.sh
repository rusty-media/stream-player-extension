#!/usr/bin/env bash
# Packs the extension for a release. The version comes from the manifest.
# With --store for the Chrome Web Store: without the key, as the store has its own.
set -euo pipefail
cd "$(dirname "$0")/.."
VERSION="$(sed -n 's/.*"version": "\([^"]*\)".*/\1/p' extension/manifest.json)"
OUT="$PWD/dist/stream-player-extension-$VERSION.zip"
[ "${1:-}" = "--store" ] && OUT="${OUT%.zip}-store.zip"
mkdir -p dist
rm -f "$OUT"
(cd extension && zip -qrX "$OUT" . -x '.*' '*/.*')
if [ "${1:-}" = "--store" ]; then
  WORK="$(mktemp -d "${TMPDIR:-/tmp}/package.XXXXXX")"
  trap 'rm -r "$WORK"' EXIT
  sed '/^  "key": /d' extension/manifest.json > "$WORK/manifest.json"
  (cd "$WORK" && zip -qX "$OUT" manifest.json)
fi
echo "$OUT"
