#!/usr/bin/env bash
# Only run against your own trusted build. Never install or use a desktop session.
set -euo pipefail
release=$(cd "$(dirname "$0")" && pwd -P)
out=$(realpath -e "${1:?artifact directory}")
origin=${2:?expected origin}
t=$(mktemp -d); trap 'rm -rf "$t"' EXIT
(cd "$out"; sha256sum -c SHA256SUMS)
cd "$t"
dpkg-deb -x "$out"/*.deb deb
dpkg-deb -e "$out"/*.deb control
sh -n control/prerm
tar xzf "$out"/*.tar.gz
base=privacy-first-agent
cmp "$base/start" "deb/opt/$base/start"
diff -qr "$base/resources" "deb/opt/$base/resources"
test -x "$base/start" && test -x "$base/resources/app/bin/node" || exit 1
test ! -u "$base/chrome-sandbox"
dpkg-deb -c "$out"/*.deb | grep '^-rwsr-xr-x root/root .*chrome-sandbox$'
bash "$release/check-model.sh" "$base/resources/app"
mkdir win
if compgen -G "$out/*.exe" >/dev/null; then
 7z x -owin "$out"/*.exe 'new/*' >/dev/null
 exe=$(find win -name PrivacyFirstAgent.exe -type f -print -quit)
 test -s "$exe"
 wdir=$(dirname "$exe")
 for path in desktop/{release-config.json,main.cjs,preload.cjs,worker.mjs,index.html,node_modules/qrcode/package.json} node_modules/fastify/package.json package.json connected/{tools,bridge,broker,protocol}.mjs ubuntu/keyring.py windows/pair.mjs dist/server/http-server.js; do
  cmp "$wdir/resources/app/$path" "$base/resources/app/$path"
 done
 test -s "$wdir/resources/app/bin/node.exe"
 test ! -e "$wdir/resources/app/detector"
fi
if find win deb "$base" \( -name '.env*' -o -name default_app.asar -o -name device.dpapi \) -print | grep .; then exit 1; fi
mkdir -m700 home
cd "$base/resources/app"
env -i PATH=/usr/bin:/bin HOME="$t/home" XDG_RUNTIME_DIR="$t/home" TMPDIR="$t/home" ORIGIN="$origin" timeout 25 dbus-run-session -- sh -ec '
 eval "$(printf synthetic | /usr/bin/gnome-keyring-daemon --unlock --components=secrets)"
 exec ./bin/node --input-type=commonjs
' <<'JS'
const assert=require('node:assert/strict');
assert.equal(require('./package.json').main,'desktop/main.cjs');
const child=require('node:child_process').fork('desktop/worker.mjs',[],{execArgv:[]});
const invoke=action=>new Promise(resolve=>{child.once('message',resolve);child.send({action})});
(async()=>{
 const boot=await invoke('boot');
 assert.equal(boot.origin,process.env.ORIGIN);
 assert.equal(boot.connection,'Not connected');
 assert.equal((await invoke('disconnect')).error,'');
 child.on('exit',code=>{assert.equal(code,0);console.log('Bundled worker: boot, disconnect, exit passed')});
 child.disconnect();
})().catch(e=>{child.kill();throw e});
JS
