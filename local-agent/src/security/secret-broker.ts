// Not an HTTP route. Only the desktop's confirmed one-shot action can invoke this.
export async function approvedRequest(vault:{use(token:string,kind:string):string},token:string,service:string,
  active:()=>boolean,send:typeof fetch=fetch):Promise<number>{
  try {
    const kind=/^\[\[PRIVATE_(AUTH_TOKEN|SECRET_KEY)_[a-f0-9]{32}\]\]$/.exec(token)?.[1];
    if(!kind||!active()||process.env.NODE_TLS_REJECT_UNAUTHORIZED==='0')throw Error();
    const github=service==='github-profile';
    if(!github&&service!=='openai-models')throw Error();
    const url=github?'https://api.github.com/user':'https://api.openai.com/v1/models';
    const key=vault.use(token,kind);
    if(!(github?/^(?:ghp_|github_pat_)[A-Za-z0-9_]{20,240}$/:/^sk-[A-Za-z0-9_-]{20,300}$/).test(key)||!active())throw Error();
    const response=await send(url,{method:'GET',headers:{Authorization:`Bearer ${key}`,'User-Agent':'PrivacyFirst-Local'},
      redirect:'error',credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(8000)});
    await response.body?.cancel();
    if(response.redirected||!active()||response.status>=300&&response.status<400)throw Error();
    return response.status;
  }catch{throw new Error('Request refused');}
}
