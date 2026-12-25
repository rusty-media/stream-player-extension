#!/usr/bin/env bash
# Packs the extension for a release. The version comes from the manifest.
set -euo pipefail
cd "$(dirname "$0")/.."
VERSION="$(sed -n 's/.*"version": "\([^"]*\)".*/\1/p' extension/manifest.json)"
OUT="$PWD/dist/stream-player-extension-$VERSION.zip"
mkdir -p dist
rm -f "$OUT"
(cd extension && zip -qrX "$OUT" . -x '.*' '*/.*')
echo "$OUT"
