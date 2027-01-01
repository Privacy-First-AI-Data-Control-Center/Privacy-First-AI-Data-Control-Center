#!/usr/bin/env bash
# Rehearse relocation without starting Electron, hooks or a service.
set -euo pipefail
release=$(cd "$(dirname "$0")" && pwd -P)
t=$(mktemp -d); trap 'rm -rf "$t"' EXIT
mkdir "$t/app" "$t/home"
test -f "$release/stage-model.sh" || { echo 'missing Linux detector staging' >&2; exit 1; }
bash "$release/stage-model.sh" "$t/app"
mv "$t/app" "$t/moved app"
cd "$t/home"
bash "$release/check-model.sh" "$t/moved app"
