#!/usr/bin/env bash
# Installs a Host archive as a user would and checks that the result works.
# Usage: tests/install_smoke.sh yag-linux-x86_64.tar.gz [EXPECTED_VERSION]
set -euo pipefail
archive=$(realpath "$1"); expected=${2:-}
work=$(mktemp -d); pid=
cleanup() { if [[ -n "$pid" ]]; then kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; fi; rm -rf "$work"; }
trap cleanup EXIT
mkdir -p "$work/home" "$work/archive"
tar -xzf "$archive" -C "$work/archive"
as_user() { env -i PATH=/usr/bin:/bin HOME="$work/home" YAG_ALLOW_ROOT=1 "$@"; }

as_user sh "$work/archive/install.sh"
config="$work/home/.config/yag/yag.env"; yag="$work/home/.local/bin/yag"
[[ $(stat -c %a "$config") == 600 ]]
[[ -z "$expected" || $(as_user "$yag" --version) == "yag $expected" ]]

# An update must replace the program and keep the user's key.
before=$(sha256sum < "$config")
as_user sh "$work/archive/install.sh"
[[ "$before" == "$(sha256sum < "$config")" ]]

cd /
(exec env -i PATH=/usr/bin:/bin HOME="$work/home" "$yag") & pid=$!  # exec: the PID must be YAG itself
port=$(sed -n 's/^YAG_PORT=//p' "$config"); key=$(sed -n 's/^YAG_API_KEY=//p' "$config")
for _ in $(seq 50); do curl -fs "http://127.0.0.1:$port/health" >/dev/null && break; sleep .1; done
curl -fsS "http://127.0.0.1:$port/" | grep -q '<div id="root">'
curl -fsS -H "Authorization: Bearer $key" "http://127.0.0.1:$port/api/status" | grep -q '"status":"ok"'
kill "$pid"; wait "$pid"; pid=

as_user sh "$work/archive/install.sh" --uninstall
[[ ! -e "$work/home/.local/share/yag" && ! -L "$yag" && -f "$config" ]]
echo "Host archive installs, updates, serves the Console and uninstalls cleanly."
