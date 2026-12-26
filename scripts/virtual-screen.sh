#!/bin/sh
# Runs a command on a private virtual screen, away from the desktop of the user.
# Uses KWin when it is installed, Xvfb otherwise.
set -u
if [ "${1-}" != --inside ]; then
  # A session bus of its own, that starts no service: neither the desktop nor the keyring of the
  # user can be reached.
  env -u DISPLAY -u WAYLAND_DISPLAY \
    dbus-run-session --config-file="$(dirname "$0")/private-bus.conf" -- sh "$0" --inside "$@"
  exit
fi
shift
if ! command -v kwin_wayland >/dev/null; then
  exec xvfb-run --auto-servernum --server-args='-screen 0 1400x1000x24' "$@"
fi
socket="doublepush-$$"
kwin_wayland --virtual --no-lockscreen --no-global-shortcuts \
  --socket "$socket" --width 1400 --height 1000 >/dev/null 2>&1 &
screen=$!
trap 'kill "$screen" 2>/dev/null' EXIT INT TERM
tries=0
while [ ! -S "$XDG_RUNTIME_DIR/$socket" ] && [ "$tries" -lt 100 ]; do
  sleep 0.1
  tries=$((tries + 1))
done
WAYLAND_DISPLAY="$socket" ELECTRON_OZONE_PLATFORM_HINT=wayland "$@"
