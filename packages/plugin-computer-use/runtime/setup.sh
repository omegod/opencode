#!/usr/bin/env bash
# Prepare the macOS arm64 runtime without replacing a user's Node installation.
set -euo pipefail
cd "$(dirname "$0")"
[[ "$(uname -sm)" == "Darwin arm64" ]] || { echo 'Requires macOS arm64' >&2; exit 1; }
name=node-v24.24.0-darwin-arm64
work="$(mktemp -d "${TMPDIR%/}/opencode-cua.XXXXXXXX")"
trap 'rm -rf "$work"' EXIT
archive="${1:-$work/$name.tar.gz}"
if [[ $# == 0 ]]; then
  curl -fLSs "https://nodejs.org/dist/v24.24.0/$name.tar.gz" -o "$archive"
fi
echo "a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14  $archive" | shasum -a 256 -c -
tar -xzf "$archive" -C "$work" "$name/bin/node" "$name/LICENSE" "$name/include/node"
mkdir -p bin
mv "$work/$name/bin/node" bin/node
mv "$work/$name/LICENSE" bin/LICENSE.node
export PATH="$PWD/bin:$PATH"
npm ci --workspaces=false --ignore-scripts --no-audit --no-fund
# The published animation package ships Swift and Metal sources only. Without the binary
# its Cordis plugin silently skips all operation feedback, including reduced motion.
bin/node node_modules/@deepseek-ai/dsh-cua-animations/native/build.mjs
xcrun clang -O2 -fobjc-arc -bundle -undefined dynamic_lookup -I"$work/$name/include/node" \
  -framework Foundation -framework IOSurface surface.m -o bin/surface.node
# Node strips types only outside node_modules. These upstream presentation modules have no runtime imports.
cp node_modules/@deepseek-ai/dsh-cua/src/client/actions/{action-model,key-notation,locales}.ts bin/
bin/node --input-type=module -e 'await import("@deepseek-ai/dsh-cua-macos")'
