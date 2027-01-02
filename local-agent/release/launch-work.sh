#!/bin/bash
set -eu
umask 077
base="$HOME/.local/opt/privacy-work-150"
export TMPDIR="/run/user/$(id -u)" PFAI_STATE_DIR="$HOME/.local/share/privacy-first-agent"
node=/opt/privacy-first-agent/resources/app/bin/node
if [[ ${1:-} == controls ]]; then exec "$node" "$base/work-controls.mjs"; fi
[[ $1 == work || $1 == strict ]] || exit 2
[[ $(dpkg-query -W -f='${Version}' privacy-first-agent) == 1.5.0 ]] || exit 3
export PFAI_AGY_PROJECT="$HOME/AGY-Privacy-Test/workspace" PFAI_AGY_SELECTIVE=1 PFAI_AGY_VAULT=1
[[ -O $PFAI_AGY_PROJECT && $(stat -c %a "$PFAI_AGY_PROJECT") == 700 ]] || exit 4
unset PFAI_WORK_DISCOVERY
exec 9>"$TMPDIR/privacy-work-switch.lock"
flock -n 9 || exit 5
session="$PFAI_STATE_DIR/hook-session.json"
timeout 20 /opt/privacy-first-agent/start --quit 9>&- >/dev/null 2>&1 || exit 6
for i in {1..60}; do if [[ ! -e $session ]] && ! pgrep -u "$UID" -f "^(/opt/privacy-first-agent|$base)/start( |$)" >/dev/null; then break; fi; sleep .25; done
[[ ! -e $session ]] || exit 7
exe=/opt/privacy-first-agent/start
if [[ $1 == work ]]; then export PFAI_WORK_DISCOVERY=1; exe="$base/start"; fi
setsid -f "$exe" --background 9>&- </dev/null >/dev/null 2>&1
for i in {1..45}; do if [[ -f $session ]]; then exit 0;fi;sleep 1;done
exit 8
