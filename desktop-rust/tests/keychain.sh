#!/bin/bash
set -eu
export CARGO_HOME="${CARGO_HOME:-$HOME/.cargo}" RUSTUP_HOME="${RUSTUP_HOME:-$HOME/.rustup}"
export HOME=$(mktemp -d "${TMPDIR:?}/native.XXXXXXXX")
export XDG_RUNTIME_DIR="$HOME" XDG_DATA_HOME="$HOME/data" XDG_CONFIG_HOME="$HOME/config" XDG_CACHE_HOME="$HOME/cache"
unset GNOME_KEYRING_CONTROL DBUS_SESSION_BUS_ADDRESS DISPLAY WAYLAND_DISPLAY
dbus-run-session -- bash -eu -c '
  printf synthetic | gnome-keyring-daemon --unlock --components=secrets --control-directory="$HOME/keys" >/dev/null
  for phase in store restart down; do
    if [ "$phase" = down ]; then export DBUS_SESSION_BUS_ADDRESS="unix:path=$HOME/absent"; fi
    PFAI_DISPOSABLE_PHASE=$phase cargo test --locked --offline --lib isolated_keychain -- --ignored
  done'