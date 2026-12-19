#!/usr/bin/env bash
# Builds the fork's macOS arm64 release: OpenCode.app, update ZIP, DMG, and the same
# electron-updater latest-mac.yml the fork published before Rune. The Rune updater reads that
# manifest through its electron-yaml feed, so existing 2.5.1-fork.* installs and new builds share
# one omegod/opencode release line.
#
# Usage:
#   build-fork-mac.sh <version> [out-dir]
#
# Environment:
#   OPENCODE_RUNE_PROFILE        release-thin (default) or release
#   OPENCODE_FORK_BUILD_CLI      1 (default) builds the bundled CLI first
#   OPENCODE_FORK_CLI_DIST       defaults to packages/cli/dist
#   FORK_MAC_SIGN_IDENTITY       defaults to RedixDevCert when that identity exists
#   OPENCODE_RUNE_BUNDLE_ID      defaults to ai.opencode.desktop
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../../.." && pwd -P)"
REPO="$(cd "$ROOT/../.." && pwd -P)"
VERSION="${1:?usage: build-fork-mac.sh <version> [out-dir]}"
OUT="${2:-$REPO/dist-fork/$VERSION}"
PROFILE="${OPENCODE_RUNE_PROFILE:-release-thin}"
CHANNEL="stable"
BUNDLE_ID="${OPENCODE_RUNE_BUNDLE_ID:-ai.opencode.desktop}"
export OPENCODE_RUNE_VERSION="$VERSION"
export OPENCODE_RUNE_BUILD_CHANNEL="$CHANNEL"
export OPENCODE_RUNE_BUNDLE_ID="$BUNDLE_ID"
export OPENCODE_RUNE_PROFILE="$PROFILE"
export OPENCODE_RUNE_BUNDLE_CLI=0
export OPENCODE_RUNE_PGO_USE="${OPENCODE_RUNE_PGO_USE:-0}"

command -v cargo >/dev/null || { echo "cargo is required" >&2; exit 1; }
[ "$(uname -m)" = arm64 ] || { echo "this fork release script builds macOS arm64 only" >&2; exit 1; }

mkdir -p "$OUT"
rm -rf "$OUT/OpenCode.app" "$OUT/opencode-desktop-mac-arm64.zip" "$OUT/opencode-desktop-mac-arm64.dmg" "$OUT/latest-mac.yml"

if [ "${OPENCODE_FORK_BUILD_CLI:-1}" = 1 ]; then
  echo "==> building bundled opencode CLI $VERSION"
  (
    cd "$REPO/packages/cli"
    OPENCODE_CHANNEL=latest OPENCODE_VERSION="$VERSION" bun run build --single --skip-web-ui
  )
fi
CLI_SRC="${OPENCODE_FORK_CLI_DIST:-$REPO/packages/cli/dist}/cli-darwin-arm64/bin/opencode"
[ -x "$CLI_SRC" ] || { echo "missing bundled CLI at $CLI_SRC (set OPENCODE_FORK_BUILD_CLI=0 and OPENCODE_FORK_CLI_DIST)" >&2; exit 1; }

echo "==> building OpenCode.app $VERSION ($PROFILE)"
(
  backup=$(mktemp -d)
  cp "$ROOT/apps/desktop/Cargo.toml" "$ROOT/Cargo.lock" "$backup/"
  trap 'cp "$backup/Cargo.toml" "$ROOT/apps/desktop/Cargo.toml"; cp "$backup/Cargo.lock" "$ROOT/Cargo.lock"; rm -rf "$backup"' EXIT
  "$ROOT/apps/desktop/scripts/set-crate-version.sh" "$ROOT" "$VERSION"
  export OPENCODE_RUNE_BUNDLE_CLI=1 OPENCODE_RUNE_CLI_BIN="$CLI_SRC"
  "$ROOT/apps/desktop/scripts/build-app.sh" "$OUT"
)
APP="$OUT/OpenCode.app"
[ -d "$APP" ] || { echo "build-app.sh produced no $APP" >&2; exit 1; }

[[ "$("$APP/Contents/Resources/opencode-cli" --version)" == "$VERSION" ]]
[[ "$("$APP/Contents/MacOS/OpenCode" --version)" == "opencode-rune $VERSION ($CHANNEL)" ]]

SIGN="${FORK_MAC_SIGN_IDENTITY:-}"
if [ -z "$SIGN" ] && security find-identity -v -p codesigning 2>/dev/null | grep -q '"RedixDevCert"'; then
  SIGN="RedixDevCert"
fi
if [ -n "$SIGN" ]; then
  echo "==> signing with $SIGN"
  codesign --force --timestamp=none --sign "$SIGN" "$APP/Contents/Resources/opencode-cli"
  codesign --force --deep --timestamp=none --sign "$SIGN" "$APP"
else
  echo "==> no signing identity found; keeping build-app.sh's ad-hoc signature"
fi
codesign --verify --deep --strict "$APP" || { echo "codesign verification failed" >&2; exit 1; }

echo "==> packaging ZIP and DMG"
/usr/bin/ditto -c -k --keepParent "$APP" "$OUT/opencode-desktop-mac-arm64.zip"
hdiutil create -quiet -volname OpenCode -srcfolder "$APP" -ov -format UDZO "$OUT/opencode-desktop-mac-arm64.dmg"

echo "==> writing latest-mac.yml"
python3 - "$OUT" "$VERSION" <<'PY'
import base64, hashlib, os, sys, time
out, version = sys.argv[1], sys.argv[2]
files = []
for name in ("opencode-desktop-mac-arm64.zip", "opencode-desktop-mac-arm64.dmg"):
    path = os.path.join(out, name)
    data = open(path, "rb").read()
    files.append((name, base64.b64encode(hashlib.sha512(data).digest()).decode(), len(data)))
primary = files[0]
lines = [f"version: {version}", "files:"]
for name, digest, size in files:
    lines += [f"  - url: {name}", f"    sha512: {digest}", f"    size: {size}"]
lines += [f"path: {primary[0]}", f"sha512: {primary[1]}", f"size: {primary[2]}",
          "releaseDate: '" + time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime()) + "'", ""]
open(os.path.join(out, "latest-mac.yml"), "w").write("\n".join(lines))
PY

echo "==> built"
ls -lh "$OUT/OpenCode.app" "$OUT/opencode-desktop-mac-arm64.zip" "$OUT/opencode-desktop-mac-arm64.dmg" "$OUT/latest-mac.yml"
echo "App version: $("$APP/Contents/MacOS/OpenCode" --version)"
echo "Update feed: https://github.com/omegod/opencode/releases/latest/download/latest-mac.yml"
