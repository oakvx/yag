#!/usr/bin/env bash
# Runs the installed systemd user service. It uses the real home directory of
# the current user, so it is only for disposable machines such as CI runners.
# Usage: YAG_DISPOSABLE_MACHINE=1 tests/service_smoke.sh yag-linux-x86_64.tar.gz
set -euo pipefail
[[ "${YAG_DISPOSABLE_MACHINE:-}" == 1 ]] || { echo "Set YAG_DISPOSABLE_MACHINE=1 on a disposable machine." >&2; exit 2; }
config="$HOME/.config/yag/yag.env"
[[ ! -e "$config" && ! -e "$HOME/.local/share/yag" ]] || { echo "YAG is already installed here." >&2; exit 2; }
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
work=$(mktemp -d)
trap 'status=$?; if (( status )); then systemctl --user status yag --no-pager || true; fi; rm -rf "$work"; exit "$status"' EXIT
tar -xzf "$1" -C "$work"

healthy() { for _ in $(seq 100); do curl -fs "http://127.0.0.1:$port/health" >/dev/null && return; sleep .1; done; return 1; }
main_pid() { systemctl --user show --property MainPID --value yag; }
changed() { for _ in $(seq 150); do pid=$(main_pid); [[ "$pid" != 0 && "$pid" != "$1" ]] && return; sleep .1; done; return 1; }

sh "$work/install.sh"
port=$(sed -n 's/^YAG_PORT=//p' "$config")
systemctl --user enable --now yag
healthy
first=$(main_pid)

sh "$work/install.sh"  # an update restarts the running service
changed "$first"; healthy

second=$(main_pid)
kill -KILL "$second"   # a crash is followed by a restart
changed "$second"; healthy

sh "$work/install.sh" --uninstall
if systemctl --user is-active --quiet yag; then echo "The service is still active." >&2; exit 1; fi
if curl -fs --max-time 2 "http://127.0.0.1:$port/health" >/dev/null; then echo "YAG still answers." >&2; exit 1; fi
[[ -f "$config" && ! -e "$HOME/.config/systemd/user/yag.service" ]]
echo "The systemd user service starts, updates, recovers from a crash and is removed."
