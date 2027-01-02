import {afterEach, expect, it, vi} from 'vitest';
import {act, cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';
import {MemoryRouter} from 'react-router-dom';
import {PoliciesPage} from '../PoliciesPage';

const ctx=vi.hoisted(()=>({activeWorkspace:{name:'Fixture'},activeWorkspaceId:7,activeRole:'ADMIN'}));
vi.mock('../../context/WorkspaceContext',()=>({useWorkspace:()=>ctx}));
afterEach(()=>{cleanup();vi.unstubAllGlobals();vi.restoreAllMocks();});
it.each([['failed','Failed'],['stale','Stale'],['pending','Pending'],['applied','Active']])('shows %s delivery separately from desired mode and degrades offline',async(sync,label)=>{
  setup('VIEWER',false,[],{sync,updatedAt:'2026-09-18T00:00:00Z'});
  const card=await screen.findByRole('article');
  expect(card).toHaveTextContent(`${label} · Moderate`);
  expect(card).toHaveTextContent('Last report');
  fireEvent(window,new Event('offline'));
  expect(card).toHaveTextContent('Unverified · Moderate');
});
it('keeps a delayed refresh from restoring active status and editing after going offline',async()=>{
  const f=setup();
  const save=await screen.findByText('Save defaults');
  fireEvent.change(screen.getByLabelText('Workspace default'),{target:{value:'strict'}});
  expect(save).toBeEnabled();
  let resolve!:(value:Response)=>void;
  const reply={promise:new Promise<Response>(done=>{resolve=done;}),resolve};
  const before=f.request.mock.calls.length;
  const snapshot=await f.request('/protection',{});
  f.request.mockReturnValueOnce(reply.promise);
  fireEvent.click(screen.getByText('Refresh modes'));
  expect(f.request.mock.calls.length).toBe(before+2);
  fireEvent(window,new Event('offline'));
  await act(async()=>{reply.resolve(snapshot);});
  expect(screen.getByRole('article')).toHaveTextContent('Unverified · Moderate');
  expect(save).toBeDisabled();
  fireEvent.click(screen.getByText('Refresh modes'));
  await waitFor(()=>expect(save).toBeEnabled());
});
it.each(['MEMBER','VIEWER'])('%s requires an explicit applied report for the target version',async role=>{
  setup(role,false,[],{sync:undefined});
  expect(await screen.findByRole('article')).toHaveTextContent('Unverified · Moderate');
  expect(screen.queryByText('Save defaults')).toBeNull();
  expect(screen.queryByText('Save override')).toBeNull();
});
function setup(role='ADMIN',conflict=false,overrides:object[]=[],delivery:object={}){
  ctx.activeWorkspaceId=7;
  ctx.activeRole=role;
  let revision=1;
  const submissions:unknown[]=[];
  const confirm=vi.spyOn(window,'confirm').mockReturnValue(true);
  const request=vi.fn(async(url:string,init:RequestInit)=>{
    if(!url.endsWith('/protection'))return Response.json([]);
    if(init.method==='POST'){
      submissions.push(JSON.parse(String(init.body)));
      if(conflict)return Response.json({message:'hidden detail'},{status:409});
      return Response.json({revision:++revision});
    }
    return Response.json({settings:{revision,defaultMode:revision===1?'moderate':'strict',floor:'normal',overrides},
      version:'v1-1234567890abcdef',
      history:[{actorType:'USER',occurredAt:'2026-09-18T00:00:00Z',metadata:{revision,defaultMode:'moderate',floor:'normal'}}],
      devices:[{deviceId:'42',active:revision===1,sync:revision===1?'applied':'pending',updatedAt:new Date().toISOString(),reportedVersion:revision===1?'v1-1234567890abcdef':null,...delivery,
        desired:{mode:'moderate',minimum:'normal',tools:{antigravity:'strict'},floors:{antigravity:'moderate'},transitions:[]}}]});
  });
  vi.stubGlobal('fetch',request);
  const ui=()=> <MemoryRouter><PoliciesPage/></MemoryRouter>;
  const result=render(ui());
  return {request,submissions,confirm,switchWorkspace:()=>{ctx.activeWorkspaceId=8;result.rerender(ui());}};
}
it('Policies saves versioned defaults and a temporary device tool override, showing pending until acknowledged',async()=>{
  const f=setup();
  const field=await screen.findByLabelText('Workspace default');
  expect(field).toHaveValue('moderate');
  expect(screen.getByText('Active · Moderate')).toBeVisible();
  expect(screen.getByText(/Antigravity · Strict/)).toBeVisible();
  fireEvent.change(field,{target:{value:'strict'}});
  const save=screen.getByText('Save defaults');
  fireEvent.click(save);
  expect(save).toBeDisabled();
  expect(await screen.findByText('Pending · Moderate')).toBeVisible();
  expect(f.submissions[0]).toEqual({revision:1,defaultMode:'strict',floor:'normal'});
  for(const [name,value] of [['Device','42'],['Tool','antigravity'],['Override mode','strict'],['Duration','15']])
    fireEvent.change(screen.getByLabelText(name!),{target:{value}});
  fireEvent.click(screen.getByText('Save override'));
  await waitFor(()=>expect(f.submissions[1]).toEqual({revision:2,deviceId:'42',tool:'antigravity',mode:'strict',minutes:15}));
  expect(f.request).toHaveBeenCalledWith('/api/v1/workspaces/7/protection',expect.objectContaining({method:'POST'}));
});
it('viewer sees protection history without mutation controls, switching workspace discards old settings',async()=>{
  const f=setup('VIEWER');
  expect(await screen.findByText('Protection history')).toBeVisible();
  expect(screen.getByRole('article')).toHaveTextContent('Device minimum · Normal');
  expect(screen.getByRole('article')).toHaveTextContent('Antigravity · Strict (minimum Moderate)');
  expect(screen.getByText(/Only owners and admins can change protection/)).toBeVisible();
  expect(screen.queryByText('Save defaults')).toBeNull();
  expect(screen.queryByText('Save override')).toBeNull();
  f.switchWorkspace();
  expect(screen.queryByText('Active · Moderate')).toBeNull();
  await waitFor(()=>expect(f.request).toHaveBeenCalledWith('/api/v1/workspaces/8/protection',expect.anything()));
});
it('guards the minimum, cancellation and stale edits without disclosing server details',async()=>{
  const f=setup('OWNER',true);
  const floor=await screen.findByLabelText('Minimum mode');
  fireEvent.change(floor,{target:{value:'strict'}});
  const save=screen.getByText('Save defaults');
  expect(save).toBeDisabled();
  fireEvent.change(floor,{target:{value:'moderate'}});
  f.confirm.mockReturnValueOnce(false);
  fireEvent.click(save);
  expect(f.submissions).toHaveLength(0);
  fireEvent.click(save);
  expect(await screen.findByText(/Settings changed elsewhere/)).toBeVisible();
  expect(screen.queryByText(/hidden detail/)).toBeNull();
});
it('previews intersecting admin minimums and desktop preferences before saving a temporary override',async()=>{
  const f=setup('ADMIN',false,[
    {source:'admin',deviceId:null,tool:'antigravity',mode:'strict',expiresAt:null},
    {source:'desktop',deviceId:'42',tool:null,mode:'moderate',expiresAt:null},
  ]);
  fireEvent.change(await screen.findByLabelText('Device'),{target:{value:'42'}});
  fireEvent.change(screen.getByLabelText('Duration'),{target:{value:'15'}});
  fireEvent.change(screen.getByLabelText('Override mode'),{target:{value:'normal'}});
  const preview=screen.queryByRole('region',{name:'Override preview'});
  expect(preview!==null).toBe(true);
  expect(preview).toHaveTextContent('Device #42 · Antigravity · Strict (minimum Strict)');
  expect(preview).toHaveTextContent('Device #42 · Codex CLI · Moderate (minimum Normal)');
  fireEvent.change(screen.getByLabelText('Tool'),{target:{value:'codex'}});
  fireEvent.change(screen.getByLabelText('Override mode'),{target:{value:'strict'}});
  expect(preview).not.toHaveTextContent('Antigravity');
  expect(preview).toHaveTextContent('Codex CLI · Strict (minimum Strict)');
  expect(preview).toHaveTextContent('After 15 minutes: Moderate');
  expect(f.submissions).toHaveLength(0);
});
