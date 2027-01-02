#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(dirname "$0")"
root="$HOME/AGY-Privacy-Test/workspace"
deb=privacy-first-agent_1.5.0_amd64.deb
[[ $EUID != 0 && -O $root && $(realpath -e "$root") == "$root" && $(stat -c %a "$root") == 700 ]] || { printf 'Use your normal account and the original private test folder.\n'; exit 1; }
printf '%s  %s\n' 2cc5edd8efe81e2cfc835db22a4a19bb3499f9025530b581945485c2e37b8c13 "$deb" | sha256sum -c -
version=$(dpkg-query -W -f='${Version}' privacy-first-agent)
printf 'Installed: %s. Target: 1.5.0.\n' "$version"
[[ ${1:-} != --check ]] || exit 0
printf 'This will enable encrypted 24-hour retention of detected values in the test workspace. Close AGY now.\n'
read -r -p 'Type ENABLE to continue: ' consent
[[ $consent == ENABLE ]] || exit 1
[[ "$version" == 1.4.0 || "$version" == 1.5.0 ]] || exit 1
if [[ $version == 1.4.0 ]]; then
  sudo apt install "./$deb"
fi
[[ $(dpkg-query -W -f='${Status} ${Version}' privacy-first-agent) == 'install ok installed 1.5.0' ]] || exit 1
[[ -z $(dpkg -V privacy-first-agent) ]] || exit 1
timeout 25 /opt/privacy-first-agent/start --quit
python3 - <<'PY'
import os,time,pathlib
for i in range(60):
    if not any(os.path.realpath(p).startswith('/opt/privacy-first-agent/') for p in pathlib.Path('/proc').glob('[0-9]*/exe')):break
    time.sleep(.25)
else:raise SystemExit('Quit Privacy First from tray and run again.')
PY
PFAI_AGY_PROJECT="$root" PFAI_AGY_SELECTIVE=1 PFAI_AGY_VAULT=1 setsid -f /opt/privacy-first-agent/start </dev/null >/dev/null 2>&1
python3 - <<'PY'
from pathlib import Path
import subprocess,json,uuid,time
root=Path.home()/'AGY-Privacy-Test/workspace'
app=Path('/opt/privacy-first-agent/resources/app')
for i in range(40):
    time.sleep(1)
    try:
        if any(p.readlink()==app/'bin/node' and {b'PFAI_AGY_VAULT=1', b'PFAI_AGY_SELECTIVE=1', ('PFAI_AGY_PROJECT='+str(root)).encode()} <= set((p.parent/'environ').read_bytes().split(b'\0')) for p in Path('/proc').glob('[0-9]*/exe') if p.exists() and p.parent.stat().st_uid==root.stat().st_uid):break
    except OSError:continue
else:raise SystemExit('No selective worker detected. Check the agent window.')
time.sleep(6)
args={'CommandLine':'ls -la '+str(root)}
msg={'toolCall':{'name':'run_command','args':args,'id':str(uuid.uuid4())},'cwd':str(root)}
reply=subprocess.run([app/'bin/node',app/'connected/bridge.mjs',Path.home()/'.local/share/privacy-first-agent','antigravity'],input=json.dumps(msg),text=True,capture_output=True,timeout=10)
v=json.loads(reply.stdout);cmd=v.get('overwrite',{}).get('CommandLine','')
if v.get('decision')!='allow' or not cmd.startswith('printf ') or 'public.txt' not in cmd or '.env' in cmd:raise SystemExit('Listing rewrite not verified. Check pairing, policy sync and AGY hooks. Use synthetic files only.')
print('Vault mode selected. Check the desktop vault before using it. Filtered listing hook verified. Restart AGY and test with synthetic data only.')
PY