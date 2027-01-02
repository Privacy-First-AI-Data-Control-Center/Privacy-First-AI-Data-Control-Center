#!/usr/bin/env bash
# Cross-build on Ubuntu from the locked production dependency sets.
set -euo pipefail
umask 022
if [[ $# != 3 && ! ( $# == 4 && $4 == --linux-only ) ]]; then
 echo 'usage: build.sh ORIGIN RUNTIME NEW_OUTPUT [--linux-only]' >&2; exit 2
fi
windows=true
if [[ ${4:-} == --linux-only ]]; then windows=false; fi
src=$(cd "$(dirname "$0")/.." && pwd -P)
origin=${1:?origin}; out=${3:?new output directory}
node -e '
 try {
  const u=new URL(process.argv[1]);
  if(u.origin===process.argv[1] && (u.protocol==="https:" ||
    (u.protocol==="http:" && ["localhost","127.0.0.1","[::1]"].includes(u.hostname)))) process.exit(0)
 } catch {}
 console.error("invalid origin");process.exit(1)' "$origin"
if [[ -e $out || -L $out ]]; then echo 'output already exists' >&2; exit 1; fi
runtime=$(realpath -e "$2")
cache=$(dirname "$(dirname "$runtime")")
win=${WIN_PAYLOAD:-$cache/win-build/payload}
linux=${LINUX_NODE:-$cache/ubuntu-build/node.tar.xz}
if $windows && ! command -v makensis >/dev/null; then
 export PATH="$cache/win-build/tools/usr/bin:$PATH" NSISDIR="$cache/win-build/tools/usr/share/nsis"
fi
check(){ printf '%s  %s\n' "$1" "$2" | sha256sum -c -; }
check 274b637d90afc70e027efac2423161769b4ccc953c3af248d0287af6e6fe5d4c "$runtime/electron-v45.8.3-linux-x64.zip"
check 1805bcd35e6815559bd2eb97db438d3fdb0eb3a5e6a977b7c1badca76337e9ce "$linux"
if $windows; then
 check ecd177071a451c969516cc945187ea1c9dcd5c95804c852081e8d36a994c7600 "$runtime/electron-v45.8.3-win32-x64.zip"
 check dccc52de28d8df2ee22d2062424f8c563070d95d8ad70c54c4bf01d590dec14f "$win/node.exe"
 check c738ae413cf561f174e34f6961f8ca458aae2369a73640dda6234c629b98bcc4 "$win/NODE-LICENSE.txt"
fi
version=$(node -p 'require(process.argv[1]).version' "$src/desktop/package.json")
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
work=$(mktemp -d "$(dirname "$(realpath -m "$out")")/.pack.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
out=$(realpath -m "$out")
cd "$work"
export HOME=$work/home NPM_CONFIG_USERCONFIG=/dev/null
mkdir home artifacts home/state
export PFAI_STATE_DIR=$HOME/state
app=$work/app
mkdir -p app/{desktop,ubuntu,windows,connected,bin}
"$src/node_modules/.bin/tsc" -p "$src/tsconfig.build.json" --outDir "$app/dist"
cp "$src/../LICENSE" "$src/"package{,-lock}.json app/
cp "$src/windows/pair.mjs" app/windows/
cp "$src/ubuntu/keyring.py" app/ubuntu/
cp "$src/desktop/"{package.json,package-lock.json,*.cjs,*.mjs,pf_use.py,index.html,style.css,ui.js} app/desktop/
cp "$src/connected/"{config,inventory,tools,broker,bridge,protocol}.mjs app/connected/
for dir in app app/desktop; do
 npm --prefix "$dir" ci --ignore-scripts --omit=dev --no-audit --no-fund --no-bin-links --prefer-offline
done
node - "$origin" <<'JS'
const fs=require('node:fs'), pkg=require('./app/package.json'), {version,productName,name}=require('./app/desktop/package.json');
fs.writeFileSync('app/package.json',JSON.stringify({...pkg,version,productName,name,main:'desktop/main.cjs'}));
fs.writeFileSync('app/desktop/release-config.json',JSON.stringify({origin:process.argv[2]}));
JS
node --check app/desktop/main.cjs
node --check app/desktop/preload.cjs
node --input-type=module -e 'import {Pairing} from "./app/desktop/core.mjs"; new Pairing(process.argv[1]); await import("./app/connected/tools.mjs")' "$origin"
stage(){
 unzip -q "$runtime/electron-v45.8.3-$1-x64.zip" -d "$2"
 rm "$2/resources/default_app.asar"
 cp -R app "$2/resources/app"
}
if $windows; then
 stage win32 payload
 mv payload/electron.exe payload/PrivacyFirstAgent.exe
 cp "$win/node.exe" payload/resources/app/bin/
 cp "$win/NODE-LICENSE.txt" payload/resources/app/
 cp "$src/release/setup.nsi" .
 exe=PrivacyFirstAgent-$version-Setup-x64.exe
 makensis -V2 -DVERSION="$version" -DOUTPUT="artifacts/$exe" setup.nsi
 7z t "artifacts/$exe"
 rm -rf payload
fi
base=root/opt/privacy-first-agent
mkdir -p root/{DEBIAN,opt,usr/share/applications,usr/share/icons/hicolor/512x512/apps}
stage linux "$base"
mv "$base/electron" "$base/start"
chmod 755 "$base/start" "$base/chrome-sandbox"
agent=$base/resources/app
install -Dm755 "$src/ubuntu/privacy-project" root/usr/bin/privacy-project
bash "$src/release/stage-model.sh" "$agent"
bash "$src/release/check-model.sh" "$agent"
tar -xJf "$linux" --strip-components=2 -C "$agent/bin" node-v22.23.4-linux-x64/bin/node
tar -xJOf "$linux" node-v22.23.4-linux-x64/LICENSE > "$agent/NODE-LICENSE"
"$agent/bin/node" --version
cp "$src/../.github/assets/logo.png" root/usr/share/icons/hicolor/512x512/apps/privacy-first-agent.png
entry=root/usr/share/applications/privacy-first-agent.desktop
sed '/^Actions=/,$d' "$src/ubuntu/privacy-first-agent.desktop" > "$entry"
desktop-file-validate "$entry"
sed -e "s/^Version:.*/Version: $version/" -e '/^Depends:/,$d' "$src/ubuntu/control" > root/DEBIAN/control
cat >>root/DEBIAN/control <<'CONTROL'
Depends: libc6, libstdc++6, libgcc-s1, python3, python3-gi, gir1.2-secret-1, gnome-keyring, libgtk-3-0 | libgtk-3-0t64, libnss3, libxss1, libasound2 | libasound2t64, libgbm1, libx11-xcb1, libdrm2, libxkbcommon0, libatk-bridge2.0-0 | libatk-bridge2.0-0t64, libnotify4, libsecret-1-0
Description: Privacy First Agent desktop
 Connect this computer to a Privacy Control Center workspace.
CONTROL
install -m755 "$src/release/prerm" root/DEBIAN/prerm
chmod -R a+rX root
tar -C root/opt --owner=0 --group=0 -cf - privacy-first-agent | gzip -1 > "artifacts/PrivacyFirstAgent-$version-Ubuntu-x64.tar.gz"
chmod 4755 "$base/chrome-sandbox"
dpkg-deb -Zzstd -z4 --threads-max=2 --root-owner-group --build root "artifacts/privacy-first-agent_${version}_amd64.deb"
(cd artifacts; shopt -s nullglob; sha256sum *.deb *.exe *.tar.gz > SHA256SUMS; sha256sum -c SHA256SUMS)
mkdir "$out"
mv artifacts/* "$out/"
