#!/bin/sh
# Install the `mavio` command (ADR-032).
#
#   curl -fsSL https://raw.githubusercontent.com/viantonugroho11/Mavio-MCP/main/install.sh | sh
#
# Options (environment variables):
#   MAVIO_VERSION      version to install, e.g. 1.6.0 (default: latest release)
#   MAVIO_INSTALL_DIR  where to put the binary (default: ~/.mavio/bin)
#   MAVIO_DOWNLOAD_BASE  mirror that serves the release assets (optional)
#
# The download is checked against the release's SHA256SUMS before it is
# installed. Shell profiles are never edited; the script prints the PATH line.
set -eu

REPO="viantonugroho11/Mavio-MCP"
INSTALL_DIR="${MAVIO_INSTALL_DIR:-$HOME/.mavio/bin}"

say() { printf '%s\n' "$*"; }
fail() { printf 'mavio install: %s\n' "$*" >&2; exit 1; }

case "$(uname -s)" in
  Darwin) os=darwin ;;
  Linux) os=linux ;;
  *) fail "unsupported OS $(uname -s). On Windows, use: npm i -g mavio-mcp" ;;
esac
case "$(uname -m)" in
  x86_64 | amd64) arch=x64 ;;
  arm64 | aarch64) arch=arm64 ;;
  *) fail "unsupported CPU $(uname -m). Use: npm i -g mavio-mcp" ;;
esac

if command -v curl >/dev/null 2>&1; then
  fetch() { curl -fsSL --retry 3 -o "$2" "$1"; }
elif command -v wget >/dev/null 2>&1; then
  fetch() { wget -q -O "$2" "$1"; }
else
  fail "curl or wget is required"
fi

if command -v sha256sum >/dev/null 2>&1; then
  sha256() { sha256sum "$1" | cut -d ' ' -f 1; }
elif command -v shasum >/dev/null 2>&1; then
  sha256() { shasum -a 256 "$1" | cut -d ' ' -f 1; }
else
  fail "sha256sum or shasum is required to verify the download"
fi

if [ -n "${MAVIO_DOWNLOAD_BASE:-}" ]; then
  base="${MAVIO_DOWNLOAD_BASE%/}"
elif [ -n "${MAVIO_VERSION:-}" ]; then
  base="https://github.com/$REPO/releases/download/v${MAVIO_VERSION#v}"
else
  base="https://github.com/$REPO/releases/latest/download"
fi

asset="mavio-$os-$arch.tar.gz"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT INT TERM

say "Downloading $asset"
fetch "$base/$asset" "$tmp/$asset" || fail "download failed: $base/$asset"
fetch "$base/SHA256SUMS" "$tmp/SHA256SUMS" || fail "download failed: $base/SHA256SUMS"

expected="$(grep " $asset\$" "$tmp/SHA256SUMS" | cut -d ' ' -f 1)"
[ -n "$expected" ] || fail "$asset is not listed in SHA256SUMS"
actual="$(sha256 "$tmp/$asset")"
[ "$expected" = "$actual" ] || fail "checksum mismatch for $asset (expected $expected, got $actual)"

tar -xzf "$tmp/$asset" -C "$tmp"
mkdir -p "$INSTALL_DIR"
mv "$tmp/mavio" "$INSTALL_DIR/mavio"
chmod 755 "$INSTALL_DIR/mavio"

say "Installed $("$INSTALL_DIR/mavio" --version 2>/dev/null || echo mavio) to $INSTALL_DIR/mavio"
case ":$PATH:" in
  *":$INSTALL_DIR:"*) ;;
  *)
    say ""
    say "Add it to your PATH, for example in ~/.zshrc or ~/.bashrc:"
    say "  export PATH=\"$INSTALL_DIR:\$PATH\""
    ;;
esac
say ""
say "Next: mavio up"
