#!/bin/bash
set -eu
app=$(realpath "$1")
check=$(realpath "$(dirname "$0")/check.mjs")
scratch=$(mktemp -d "${TMPDIR:?}/ubuntu-test.XXXXXX")
mkdir -p "$scratch/home" "$scratch/run"; chmod 700 "$scratch/run"
cp "$check" "$app/ubuntu/check.mjs"
trap 'rm -f "$app/ubuntu/check.mjs"' EXIT
env -i PATH=/usr/bin:/bin HOME="$scratch/home" XDG_RUNTIME_DIR="$scratch/run" TMPDIR="$scratch" PFAI_PRIVATE_TEST=yes dbus-run-session -- bash -ec '
 openssl rand -hex 32 | gnome-keyring-daemon --foreground --unlock --components=secrets --control-directory "$XDG_RUNTIME_DIR/keys" >/dev/null &
 pid=$!
 sleep 1
 kill -0 "$pid"
 "$1/bin/node" --no-warnings "$1/ubuntu/check.mjs"
 kill "$pid"
' _ "$app"
