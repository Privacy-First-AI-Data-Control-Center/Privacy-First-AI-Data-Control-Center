import {execFileSync} from 'node:child_process';
import {join} from 'node:path';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {pair,start,heartbeat} from './pair.mjs';
import {createHash} from 'node:crypto';
if(process.platform!=='win32')throw Error('This launcher requires Windows');
const dir=join(process.env.LOCALAPPDATA,'PrivacyFirstAgent','state');
const shell=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
const ps=(script,input='')=>execFileSync(shell,['-NoLogo','-NoProfile','-NonInteractive','-STA','-Command',"$ErrorActionPreference='Stop'; "+script],{input,encoding:'utf8',windowsHide:true,stdio:['pipe','pipe','ignore']}).trim();
const secure=`Add-Type -AssemblyName System.Security; $b=[Convert]::FromBase64String([Console]::In.ReadToEnd());`;
function save(path,value){
 const result=ps(secure+`[Console]::Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)))`,Buffer.from(value).toString('base64'));
 if(!result)throw Error('Protection unavailable');
 writeFileSync(path,result,{flag:'wx'});
}
function load(path){
 const result=ps(secure+`[Console]::Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Unprotect($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)))`,readFileSync(path,'utf8'));
 if(!result)throw Error('Credential unavailable');return Buffer.from(result,'base64').toString();
}
const keyPath=(s,a)=>join(dir,createHash('sha256').update(s+'\0'+a).digest('hex')+'.key');
const store={name:'Windows DPAPI',getSecret(s,a){const path=keyPath(s,a);return existsSync(path)?load(path):null},setSecret(s,a,v){save(keyPath(s,a),v);return true}};
const dialog=`Add-Type -AssemblyName System.Windows.Forms
$f=New-Object Windows.Forms.Form
$f.Text='Privacy Control Center | Connect this PC';$f.Width=530;$f.Height=300;$f.StartPosition='CenterScreen';$f.FormBorderStyle='FixedDialog';$f.MaximizeBox=$false
function label($text,$y){$l=New-Object Windows.Forms.Label;$l.Text=$text;$l.SetBounds(20,$y,470,35);$f.Controls.Add($l)}
label 'Trusted backend URL (HTTPS). Use 127.0.0.1 only if the backend runs on this PC.' 15
$u=New-Object Windows.Forms.TextBox;$u.SetBounds(20,51,470,25);$f.Controls.Add($u)
label 'One-time code from Devices > Issue Code' 93
$c=New-Object Windows.Forms.TextBox;$c.SetBounds(20,120,470,25);$c.UseSystemPasswordChar=$true;$f.Controls.Add($c)
label 'Pairing sends the code to this server and enables device heartbeats and policy sync. Only connect to a server you trust.' 157
$b=New-Object Windows.Forms.Button;$b.Text='Connect PC';$b.SetBounds(355,202,135,32);$b.DialogResult='OK';$f.Controls.Add($b);$f.AcceptButton=$b
if($f.ShowDialog() -eq 'OK'){[Console]::Write(($u.Text.Trim()+[char]10+$c.Text.Trim()))}`;
const message=t=>ps(`Add-Type -AssemblyName System.Windows.Forms; [void][Windows.Forms.MessageBox]::Show([Console]::In.ReadToEnd(),'Privacy First Agent')`,t);
let server;
try{
 mkdirSync(dir,{recursive:true});
 const file=join(dir,'device.dpapi');
 if(!existsSync(file)){
  const input=ps(dialog);if(!input)process.exit(0);
  const [addr,code]=input.split('\n');const paired=await pair(addr,code);
  save(file,JSON.stringify(paired));
 }
 const profile=JSON.parse(load(file));
 if(!/^win-[a-f0-9-]{36}$/.test(profile.installationId))throw Error('Invalid identity');
 const http=globalThis.fetch;
 globalThis.fetch=(url,opts)=>http(url,{...opts,redirect:'error'});
 await heartbeat(profile);
 server=await start(profile,dir,store);
 console.log('Connected to '+profile.base+' | Workspace '+profile.workspaceId+' | Device '+profile.deviceId);
 console.log('Agent listening at 127.0.0.1:43127. Keep this window open. Ctrl+C stops the agent.\nAI tool hooks are not installed by this setup.');
 const timer=setInterval(async()=>{try{await heartbeat(profile)}catch{clearInterval(timer);await server.close();message('Agent stopped. Check your connection or device authorization, then reopen Privacy First Agent.');process.exit(1)}},30000);
 process.once('SIGINT',async()=>{clearInterval(timer);await server.close();process.exit(0)});
}catch{
 if(server)await server.close();
 try{message('Could not start the agent. Check the server URL and one-time code, Windows credential access, and port 43127. If already paired, check device authorization. To change the pairing, revoke the old device, uninstall and reinstall.')}catch{console.error('Windows PowerShell or protected storage unavailable.')}
 process.exit(1);
}
