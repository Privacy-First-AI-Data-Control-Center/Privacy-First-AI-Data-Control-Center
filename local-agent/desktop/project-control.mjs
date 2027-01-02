// Linux owner channel, separate from the tool protocol, HTTP and dashboard.
// Local processes running as the same OS user are trusted, not sandboxed.
import {createServer,createConnection} from 'node:net';
import {once} from 'node:events';
import {chmodSync,lstatSync,realpathSync,unlinkSync,openSync,closeSync,constants,fstatSync} from 'node:fs';
import {join} from 'node:path';

function endpoint(dir,server=false){
  const s=lstatSync(dir);
  if(process.platform!=='linux'||!s.isDirectory()||s.uid!==process.getuid()||
     (s.mode&0o077)||realpathSync(dir)!==dir)throw Error('Private state required');
  const path=join(dir,'project.sock');

  const existing=lstatSync(path,{throwIfNoEntry:false});
  if(!existing&&server)return path;
  if(!existing?.isSocket()||existing.uid!==s.uid||(existing.mode&0o077))throw Error('Invalid socket');
  return path;
}
// Keep a descriptor alive across bind/connect for long home paths.
function pin(dir,server=false){
  endpoint(dir,server);
  const fd=openSync(dir,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_DIRECTORY);
  const path=`/proc/self/fd/${fd}`;
  try{
    const s=fstatSync(fd);
    if(realpathSync(path)!==dir||s.uid!==process.getuid()||(s.mode&0o077))throw Error();
    return {path:join(path,'project.sock'),release:()=>closeSync(fd)};
  }catch(e){closeSync(fd);throw e;}
}
async function receive(socket){
  let line='';socket.setEncoding('utf8');
  for await(const chunk of socket.iterator({destroyOnReturn:false})){
    line+=chunk;
    if(line.length>8192)throw Error();
    if(line.includes('\n')){
      if(line.indexOf('\n')!==line.length-1)throw Error();
      return JSON.parse(line);
    }
  }
  throw Error();
}
function dispatch(scope,request){
  if(!scope||!request||typeof request!=='object')throw Error();
  const keys=Object.keys(request).sort().join(',');
  if(keys==='op'&&request.op==='status')return {ok:true,active:!!scope.folder,ready:scope.ready,computer:!!scope.computer,moderate:!!scope.moderate};
  if(request.op==='computer'&&scope.ready&&scope.moderate&&request.confirm===true&&
     (keys==='confirm,op'||(keys==='confirm,op,restore'&&request.restore===true))){
    return {ok:true,code:scope.allowComputer(request.restore===true)};
  }
  if(keys==='op'&&request.op==='off'){scope.select(null);return {ok:true};}
  if(request.op==='locate'&&keys==='code,op,token'&&scope.ready&&(!scope.computer||scope.moderate)&&
     typeof request.code==='string'&&typeof request.token==='string'){
    return {ok:true,...scope.locate(request.code,request.token)};
  }
  const restore=keys==='confirm,folder,op,restore'&&request.restore===true;
  if(request.op==='select'&&(keys==='confirm,folder,op'||restore)&&request.confirm===true&&
     typeof request.folder==='string'&&request.folder.length<=2048&&scope.ready){
    const code=scope.select(request.folder,restore);return {ok:true,code};
  }
  throw Error();
}
export async function serveProjects(dir,getScope){
  const {path,release}=pin(dir,true);
  try{
    const server=await listen(path,dir,getScope);
    server.once('close',release);return server;
  }catch(e){release();throw e;}
}
async function listen(path,dir,getScope){
  if(lstatSync(path,{throwIfNoEntry:false})){
    const old=createConnection(path);
    try{await once(old,'connect');throw Error('Already running');}
    catch(e){if(e.code!=='ECONNREFUSED')throw e;unlinkSync(endpoint(dir));}
    finally{old.destroy();}
  }
  const server=createServer(async socket=>{
    socket.on('error',()=>{});
    const deadline=setTimeout(()=>socket.destroy(),2500);
    socket.once('close',()=>clearTimeout(deadline));
    try{
      const initial=getScope();
      const request=await receive(socket);
      if(!server.listening||socket.destroyed||initial!==getScope())throw Error();
      socket.end(JSON.stringify(dispatch(initial,request))+'\n');
    }catch{socket.end('{"ok":false}\n');}
  });
  server.maxConnections=4;
  server.listen(path);await once(server,'listening');
  chmodSync(path,0o600);server.unref();server.on('error',()=>server.close());
  return server;
}
export async function requestProject(dir,request){
  const {path,release}=pin(dir);
  const socket=createConnection(path);
  const deadline=setTimeout(()=>socket.destroy(),3000);
  try{
    await once(socket,'connect');
    socket.write(JSON.stringify(request)+'\n');return await receive(socket);
  }finally{clearTimeout(deadline);socket.destroy();release();}
}
