#!/usr/bin/env bash
# Run from the build checkout. Requires Node/npm, NSIS, curl, 7z and sha256sum.
set -euo pipefail
umask 077
agent=$(cd "$(dirname "$0")/.." && pwd -P)
work=$(mktemp -d "${TMPDIR:?Set TMPDIR to a private build directory}/privacy-setup.XXXXXXXX")
mkdir -p "$work/payload/windows"
npm --prefix "$agent" run build
cd "$work"
cp "$agent/windows/setup.nsi" .
cp "$agent/windows/"{launcher,pair}.mjs payload/windows/
cp "$agent/"package{,-lock}.json "$agent/../LICENSE" payload/
cp -R "$agent/dist" payload/
node --check payload/windows/launcher.mjs
npm --prefix payload ci --omit=dev --ignore-scripts --no-audit --no-fund
curl -fsSL https://nodejs.org/dist/v22.23.4/win-x64/node.exe -o payload/node.exe
printf 'dccc52de28d8df2ee22d2062424f8c563070d95d8ad70c54c4bf01d590dec14f  payload/node.exe\n' | sha256sum -c -
curl -fsSL https://raw.githubusercontent.com/nodejs/node/v22.23.4/LICENSE -o payload/NODE-LICENSE.txt
makensis -V2 setup.nsi
7z t PrivacyFirstAgent-Setup-x64.exe
sha256sum "$work/PrivacyFirstAgent-Setup-x64.exe"
