#!/usr/bin/env bash
# Build a standalone `mavio` binary for the current OS and CPU with Node
# single executable applications (ADR-032). Run after `pnpm build`.
#
#   scripts/build-sea.sh [out-dir]    -> <out-dir>/mavio-<os>-<arch>
#
# Cross-build: set SEA_ARCH (x64 | arm64) and SEA_NODE to the official node
# binary for that target. The blob has no code cache, so it is portable.
set -euo pipefail

cd "$(dirname "$0")/.."
OUT_DIR="${1:-release}"
mkdir -p "$OUT_DIR"

case "$(uname -s)" in
  Darwin) os=darwin ;;
  Linux) os=linux ;;
  *) echo "unsupported OS: $(uname -s)" >&2; exit 1 ;;
esac
case "$(uname -m)" in
  x86_64|amd64) host_arch=x64 ;;
  arm64|aarch64) host_arch=arm64 ;;
  *) echo "unsupported CPU: $(uname -m)" >&2; exit 1 ;;
esac
arch="${SEA_ARCH:-$host_arch}"
node_bin="${SEA_NODE:-$(command -v node)}"

test -f dist-sea/mavio.cjs || { echo "dist-sea/mavio.cjs missing; run pnpm build first" >&2; exit 1; }

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

cat > "$work/sea-config.json" <<JSON
{
  "main": "$(pwd)/dist-sea/mavio.cjs",
  "output": "$work/sea-prep.blob",
  "disableExperimentalSEAWarning": true,
  "useCodeCache": false,
  "useSnapshot": false
}
JSON

node --experimental-sea-config "$work/sea-config.json"

bin="$OUT_DIR/mavio-$os-$arch"
cp "$node_bin" "$bin"
chmod u+w "$bin"

if [ "$os" = darwin ]; then
  codesign --remove-signature "$bin"
  npx --yes postject@1.0.0-alpha.6 "$bin" NODE_SEA_BLOB "$work/sea-prep.blob" \
    --sentinel-fuse NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2 \
    --macho-segment-name NODE_SEA
  codesign --sign - "$bin"
else
  npx --yes postject@1.0.0-alpha.6 "$bin" NODE_SEA_BLOB "$work/sea-prep.blob" \
    --sentinel-fuse NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2
fi

if [ "$arch" = "$host_arch" ]; then
  "$bin" --version >/dev/null
fi
echo "built $bin ($(du -h "$bin" | cut -f1))"
