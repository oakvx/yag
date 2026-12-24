#!/usr/bin/env bash
# Builds the Linux Host archive from an existing build/ and console/dist.
# Usage: scripts/package_host.sh OUTPUT.tar.gz
set -euo pipefail
cd "$(dirname "$0")/.."
output=$(realpath -m "${1:?Usage: scripts/package_host.sh OUTPUT.tar.gz}")
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT

mkdir -p "$stage/console" "$stage/licenses"
install -m 755 build/yag packaging/linux/install.sh "$stage/"
cp -r console/dist "$stage/console/"
cp -r docs README.md CHANGELOG.md LICENSE packaging/linux/yag.service "$stage/"
cp third_party/yyjson/LICENSE "$stage/licenses/yyjson.txt"
mv "$stage/console/dist/licenses.md" "$stage/licenses/console.md"
cat > "$stage/RUNTIME.txt" <<EOF
$(build/yag --version) - native Host for Linux x86_64

Requires glibc 2.34 or later and libcurl 4 (Debian 12, Ubuntu 22.04, Fedora 35
or later). The executable is dynamically linked.

  sh install.sh       install for the current user, then follow its instructions
  ./yag init && ./yag run directly from this directory instead

YAG listens on this computer only. Read docs/deployment/lan-hub.md before
making it reachable from other devices.
EOF
tar --sort=name --owner=0 --group=0 --numeric-owner -C "$stage" -czf "$output" .
