#!/bin/bash
set -euo pipefail
umask 022
src=$(cd "$(dirname "$0")/.." && pwd -P)
out=${1:?Provide a build directory}; mkdir -p "$out"; out=$(realpath "$out")
stage=$(mktemp -d "$out/stage.XXXXXX")
root=$stage/root
app=$root/opt/privacy-first-agent
mkdir -p "$app/ubuntu" "$app/windows" "$root/DEBIAN" "$root/usr/share/applications" "$root/usr/share/icons/hicolor/512x512/apps"
chmod 755 "$root"
cd "$out"
if ! test -f node.tar.xz; then curl -fsSL https://nodejs.org/dist/v22.23.4/node-v22.23.4-linux-x64.tar.xz -o node.tar.xz; fi
printf '1805bcd35e6815559bd2eb97db438d3fdb0eb3a5e6a977b7c1badca76337e9ce  node.tar.xz\n' | sha256sum -c -
tar -xJf node.tar.xz --strip-components=1 -C "$app" node-v22.23.4-linux-x64/bin/node node-v22.23.4-linux-x64/LICENSE
mv "$app/LICENSE" "$app/NODE-LICENSE"
cp "$src/../LICENSE" "$src/package.json" "$src/package-lock.json" "$app/"
npm --prefix "$src" run build
cp -r "$src/dist" "$app/"
npm --prefix "$app" ci --ignore-scripts --omit=dev --no-audit --no-fund --prefer-offline
cp "$src/windows/pair.mjs" "$app/windows/"
cp "$src/ubuntu/"{desktop.mjs,keyring.py} "$app/ubuntu/"
install -m755 "$src/ubuntu/start" "$app/start"
cp "$src/ubuntu/README.txt" "$app/"
cp "$src/../.github/assets/logo.png" "$root/usr/share/icons/hicolor/512x512/apps/privacy-first-agent.png"
cp "$src/ubuntu/privacy-first-agent.desktop" "$root/usr/share/applications/"
desktop-file-validate "$root/usr/share/applications/privacy-first-agent.desktop"
cp "$src/ubuntu/control" "$root/DEBIAN/control"
chmod -R a+rX "$root"
dpkg-deb -Zxz -z5 --threads-max=2 --root-owner-group --build "$root" "$out/privacy-first-agent_1.0.0~preview1_amd64.deb"
tar -C "$root/opt" --owner=0 --group=0 -czf "$out/PrivacyFirstAgent-Ubuntu-x64.tar.gz" privacy-first-agent
sha256sum privacy-first-agent_1.0.0~preview1_amd64.deb PrivacyFirstAgent-Ubuntu-x64.tar.gz
