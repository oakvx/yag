#!/bin/sh
# Installs or updates YAG for the current user. No root, no network access.
#   sh install.sh              install or update
#   sh install.sh --uninstall  remove the program, keep the configuration
set -eu

app="$HOME/.local/share/yag"
bin="$HOME/.local/bin/yag"
unit="$HOME/.config/systemd/user/yag.service"
config="${XDG_CONFIG_HOME:-$HOME/.config}/yag/yag.env"

fail() { echo "install.sh: $*" >&2; exit 1; }
user_systemd() { command -v systemctl >/dev/null 2>&1 && systemctl --user show-environment >/dev/null 2>&1; }

[ "$(id -u)" -ne 0 ] || [ "${YAG_ALLOW_ROOT:-}" = 1 ] || fail "run this as your normal user, not as root"

case "${1:-}" in
  "") ;;
  --uninstall)
    if user_systemd; then systemctl --user disable --now yag.service 2>/dev/null || true; fi
    rm -f "$unit"
    if [ -L "$bin" ] && [ "$(readlink "$bin")" = "$app/yag" ]; then rm -f "$bin"; fi
    if [ -f "$app/RUNTIME.txt" ]; then rm -rf "$app"; fi
    echo "YAG was removed. Your configuration is still in $config"
    exit 0 ;;
  *) fail "unknown option: $1" ;;
esac

source=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
[ -x "$source/yag" ] && [ -f "$source/console/dist/index.html" ] || fail "run this from the extracted release archive"
"$source/yag" --version >/dev/null 2>&1 ||
  fail "this binary does not run here: it needs x86_64 Linux and libcurl (Debian/Ubuntu: sudo apt install libcurl4, Fedora: sudo dnf install libcurl)"
[ "$source" != "$app" ] || fail "extract the archive outside $app"
[ ! -e "$app" ] || [ -f "$app/RUNTIME.txt" ] || fail "$app exists and is not a YAG installation"
[ ! -e "$bin" ] || [ -L "$bin" ] || fail "$bin exists and is not a link; move it first"

# Prepare the whole copy first, so a failed update leaves the old one working.
mkdir -p "$(dirname "$app")" "$(dirname "$bin")"
stage=$(mktemp -d "$app.new.XXXXXX")
trap 'rm -rf "$stage"' EXIT
cp -R "$source/." "$stage/"
chmod 755 "$stage" "$stage/yag"
old="$app.old.$$"
if [ -d "$app" ]; then mv "$app" "$old"; fi
mv "$stage" "$app"
rm -rf "$old"
ln -sfn "$app/yag" "$bin"
echo "Installed $("$app/yag" --version) in $app"

if [ -f "$config" ]; then echo "Keeping your configuration: $config"; else "$app/yag" init --config "$config"; fi

mkdir -p "$(dirname "$unit")"
sed "s|%h/.config/yag/yag.env|$config|" "$app/yag.service" > "$unit"
echo
if user_systemd; then
  systemctl --user daemon-reload
  if systemctl --user is-active --quiet yag.service; then
    systemctl --user restart yag.service
    echo "The running service was restarted with the new version."
  else
    echo "Start YAG now and at every login:  systemctl --user enable --now yag"
  fi
fi
case ":$PATH:" in *":$HOME/.local/bin:"*) run=yag ;; *) run="$bin" ;; esac
echo "Test the backend:                  $run --check"
echo "Or run it in this terminal:        $run"
port=$(sed -n 's/^YAG_PORT=//p' "$config" | tail -n 1)
echo "Console:                           http://127.0.0.1:${port:-8080}/"
echo "Sign-in key:                       grep ^YAG_API_KEY= $config"
