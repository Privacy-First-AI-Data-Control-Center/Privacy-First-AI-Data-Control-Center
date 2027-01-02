import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { it, expect, vi, afterEach } from 'vitest';
import { PoliciesPage } from '../PoliciesPage';
import { apiClient, ApiError } from '../../lib/api';
import type { Policy, PolicyRule } from '../../types/api';

const ctx = {activeWorkspaceId:5,activeRole:'ADMIN'};
vi.mock('../../context/WorkspaceContext',()=>({useWorkspace:()=>ctx}));
vi.mock('../../components/Presence',()=>({Presence:()=>null}));
vi.mock('../../components/ProtectionSettings',()=>({ProtectionSettings:()=>null}));
afterEach(()=>{cleanup();vi.restoreAllMocks();ctx.activeWorkspaceId=5;ctx.activeRole='ADMIN'});
const api=apiClient.policies;
const rule:PolicyRule={id:42,ruleType:'SENSITIVE_DATA',effect:'BLOCK',position:0,enabled:true,condition:{sensitiveTypes:['EMAIL']}};
async function open(rules:PolicyRule[]=[],status='DISABLED') {
  const version={id:8,versionNumber:2,policy_rules:rules,definitionSnapshot:{},createdAt:'2026-01-01',updatedAt:'2026-01-01'};
  const policy={id:3,name:'Synthetic',priority:1,status,currentVersion:version,updatedAt:'2026-01-01'} as Policy & {currentVersion:typeof version};
  vi.spyOn(api,'list').mockResolvedValue([policy]);
  vi.spyOn(api,'get').mockResolvedValue(policy);
  vi.spyOn(api,'versions').mockResolvedValue([version]);
  const view=render(<PoliciesPage/>);
  fireEvent.click(await screen.findByText('Synthetic'));
  await screen.findByText(/Latest v2/);
  return view;
}
it('adds a scoped rule only to the disabled latest version with validation and retry',async()=>{
  const add=vi.spyOn(api,'addRule').mockRejectedValueOnce(new ApiError(409,'private')).mockResolvedValue(rule);
  await open();
  const button=screen.getByText('Add version rule');
  fireEvent.click(button);
  const match=screen.getByLabelText('Match values');
  expect(match).toHaveFocus();expect(add).not.toHaveBeenCalled();
  fireEvent.change(match,{target:{value:' EMAIL '}});
  fireEvent.click(button);expect(button).toBeDisabled();
  expect(await screen.findByText(/conflict/i)).toBeVisible();
  fireEvent.click(button);
  expect(await screen.findByText(/Rule #42 added/)).toBeVisible();
  const {id,...payload}=rule;
  expect(add).toHaveBeenCalledWith(5,3,8,payload);
});
it('changes position, effect and enabled without replacing scope or config',async()=>{
  const patch={position:2,effect:'WARN' as const,enabled:false};
  const update=vi.spyOn(api,'updateRule').mockResolvedValueOnce({...rule,...patch,id:9}).mockResolvedValue({...rule,...patch});
  const confirm=vi.spyOn(window,'confirm').mockReturnValueOnce(false).mockReturnValue(true);
  await open([rule]);
  const button=screen.getByText('Save rule #42');
  const position=screen.getByLabelText('Position for rule #42');
  fireEvent.change(position,{target:{value:'-1'}});fireEvent.click(button);
  expect(position).toHaveFocus();expect(confirm).not.toHaveBeenCalled();
  fireEvent.change(position,{target:{value:'2'}});
  fireEvent.change(screen.getByLabelText('Effect for rule #42'),{target:{value:'WARN'}});
  fireEvent.click(screen.getByLabelText('Enabled for rule #42'));
  fireEvent.click(button);expect(update).not.toHaveBeenCalled();
  fireEvent.click(button);expect(button).toBeDisabled();
  expect(await screen.findByText(/not confirmed/i)).toBeVisible();
  fireEvent.click(button);
  expect(await screen.findByText(/Rule #42 updated/)).toBeVisible();
  expect(update).toHaveBeenCalledWith(5,3,8,42,patch);
});
it('removes only after confirmation and a positive acknowledgement',async()=>{
  ctx.activeRole='OWNER';
  const remove=vi.spyOn(api,'removeRule').mockResolvedValueOnce({deleted:false}).mockResolvedValue({deleted:true});
  vi.spyOn(window,'confirm').mockReturnValueOnce(false).mockReturnValue(true);
  await open([rule]);
  const button=screen.getByText('Remove rule #42');
  fireEvent.click(button);expect(remove).not.toHaveBeenCalled();
  fireEvent.click(button);expect(button).toBeDisabled();
  expect(await screen.findByText(/not confirmed/i)).toBeVisible();
  fireEvent.click(button);
  expect(await screen.findByText(/Rule #42 removed/)).toBeVisible();
  expect(remove).toHaveBeenCalledWith(5,3,8,42);
  expect(screen.queryByText('Save rule #42')).toBeNull();
});
it.each([['MEMBER','DISABLED'],['VIEWER','DISABLED'],['ADMIN','ACTIVE'],['OWNER','ARCHIVED']])('does not offer in-place changes for %s on %s',async(role,status)=>{
  ctx.activeRole=role;
  await open([rule],status);
  expect(screen.getByText(/Only owners and admins can edit individual rules/)).toBeVisible();
  expect(screen.queryByText('Add version rule')).toBeNull();
});
it('discards the open editor on workspace switch',async()=>{
  const view=await open([rule]);
  expect(screen.getByText('Save rule #42')).toBeVisible();
  ctx.activeWorkspaceId=6;
  view.rerender(<PoliciesPage/>);
  expect(screen.queryByText('Save rule #42')).toBeNull();
  await screen.findByText('Synthetic');
});
