import {DatabaseSync} from 'node:sqlite';
import {mkdtemp,readFile,realpath,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {expect,it,vi} from 'vitest';
import {SqliteRuntimeLedger} from '../../packages/db/src/runtime/ledger.ts';
import {acpLoginRequiredSummary,acpRefusalSummary} from '../../packages/protocol/src/execution.ts';
import {createLocalAcpWorker} from '../../apps/server/src/runtime/local-acp-worker.ts';
import {makeRuntimeTaskRoutes} from '../../apps/server/src/gateway/task-routes.ts';
import {runApprovedAcpTurn} from '../../packages/agent-drivers/src/node/index.ts';

it.each([
  ['authenticated',true],['not_required',true],['cached-unknown-then-authenticated',true],
  ['unauthenticated',false],['future-state',false],['method-error',false],['legacy-login-only',false],
] as const)('checks %s on the same ACP process before sending any task text',async(scenario,allow)=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-acp-turn-auth-')));
  try{
    const log=join(root,'synthetic-methods.log');
    const resolved=await realpath(process.execPath);
    const peer=fileURLToPath(new URL('../helpers/acp-authenticated-session-peer.mjs',import.meta.url));
    const output=vi.fn();
    const run=runApprovedAcpTurn({executable:resolved,args:[peer,scenario,log],cwd:root},
      {owner:'owner',workspace:'isolated',root},{taskId:'fixture',key:'fixture:start',prompt:'synthetic should remain private until authentication'},
      ()=>true,output);
    if(allow){
      await expect(run).resolves.toMatchObject({stopReason:'end_turn'});
      expect(output).toHaveBeenCalledExactlyOnceWith({messageId:'auth-reply',text:'fixture authenticated output'});
    }else{
      await expect(run).rejects.toThrow(scenario==='unauthenticated'?'本机 Agent 要求登录':'ACP 任务未获得可归属的执行许可');
      expect(output).not.toHaveBeenCalled();
    }
    expect((await readFile(log,'utf8')).trim().split('\n')).toEqual([
      'initialize',...(scenario==='legacy-login-only'?[]:['auth/status']),
      ...(allow?['session/new','session/prompt']:[]),
    ]);
  }finally{await rm(root,{recursive:true,force:true});}
},8000);

it.each([
  ['unauthenticated',false,true],['cached-unknown-then-signed-out',false,true],['new-auth-required',false,true],['new-auth-required',true,true],
  ['handshake-fault',false,false],['legacy-login-only',false,false],['method-error',false,false],['status-auth-error',false,false],
  ['new-http-401',false,false],['new-billing',false,false],['new-429',false,false],
  ['new-text-only',false,false],['prompt-auth-error',false,false],
] as const)('local task: %s, selection=%s, explicit pre-prompt refusal=%s',async(scenario,pinned,refused)=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-auth-task-'))),log=join(root,'methods');
  const owner={tenant:'fixture',actor:'owner'},db=new DatabaseSync(':memory:');
  const workspace='fixture',configurationRevision='be'.repeat(32),executable=await realpath(process.execPath);
  const peer=fileURLToPath(new URL('../helpers/acp-authenticated-session-peer.mjs',import.meta.url));
  const grant={owner:owner.actor,workspace,root};
  const store=new SqliteRuntimeLedger(db,Date.now,undefined,undefined,undefined,
    {...owner,workspace,configurationRevision,current:()=>true});
  const {task}=store.receive(owner,{channel:'web',installation:'runtime',thread:'direct',messageId:'m',text:'private instruction'},
    'local-acp',60_000,{mode:'direct',workspace,...(pinned?{acpSelection:{v:1,configurationRevision,model:{configId:'model',value:'one'}}}:{})});
  const {id:approvalId,actionDigest}=task.approval!;
  const onText=vi.fn(),retirementReceipt=vi.fn(),finalReceipt=vi.fn();
  const {worker,close}=createLocalAcpWorker(store,'local-acp',{onText,retirementReceipt,finalReceipt,selectedEnrollment:{workspace,configurationRevision},
    bind:async()=>({configurationRevision,grant,agent:{executable,cwd:root,args:[peer,scenario,log]},current:()=>true})});
  const app=makeRuntimeTaskRoutes({ledger:store,driverId:'local-acp',authenticate:async req=>
    req.headers.has('fixture-owner')?owner:{...owner,actor:'other'}});
  const path='/v1/runtime/tasks/'+task.id;
  try{
    store.decideApproval(owner,task.id,{approvalId,actionDigest,decision:'approve'});
    await worker.tick(owner,task.id);
    const methodList=(await readFile(log,'utf8')).trim().split('\n');
    expect(methodList.filter(m=>m==='session/prompt')).toHaveLength(scenario==='prompt-auth-error'?1:0);
    expect(methodList).not.toContain('authenticate');
    expect(methodList.every(m=>['initialize','auth/status','session/new','session/prompt'].includes(m))).toBe(true);
    const row=store.get(owner,task.id)!;
    expect(row.externalId).toBeNull();
    const ambiguous=scenario==='prompt-auth-error';
    const notice=refused?acpLoginRequiredSummary:ambiguous?null:acpRefusalSummary(
      scenario==='handshake-fault'?'connection':scenario.startsWith('new-')?'session':'authentication');
    expect(row.state).toBe(ambiguous?'submitting':'failed');
    expect(row.summary).toBe(notice);
    const view=await (await app.request(path,{headers:{'fixture-owner':'1'}})).json();
    expect(view.task).toMatchObject({state:row.state,...(notice?{unsent:true,executionSummary:notice}:{})});
    if(ambiguous){expect(view.task).not.toHaveProperty('unsent');expect(view.task).not.toHaveProperty('executionSummary');}
    expect(JSON.stringify(view)).not.toMatch(/private diagnostic|private-test-account|synthetic diagnostic|payment required/i);
    if(pinned)expect(db.prepare('SELECT count(*) AS n FROM runtime_acp_prompt_permits').get()).toEqual({n:0});
    else expect(db.prepare('SELECT spent FROM runtime_local_prompts').get()).toEqual({spent:Number(ambiguous)});
    expect((await app.request(path)).status).toBe(404);
    expect(onText).not.toHaveBeenCalled();expect(retirementReceipt).not.toHaveBeenCalled();expect(finalReceipt).not.toHaveBeenCalled();
    await worker.tick(owner,task.id); // No automatic second launch or login attempt.
    expect((await readFile(log,'utf8')).trim().split('\n')).toEqual(methodList);
  }finally{await close();db.close();await rm(root,{recursive:true,force:true});}
},8000);

it('a timed-out status read never emits explicit login evidence or opens a session',async()=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-auth-timeout-')));
  const signal=new AbortController(),onAuth=vi.fn(),log=join(root,'methods');
  try{
    const peer=fileURLToPath(new URL('../helpers/acp-authenticated-session-peer.mjs',import.meta.url));
    const run=runApprovedAcpTurn({executable:await realpath(process.execPath),args:[peer,'status-stall',log],cwd:root},
      {owner:'owner',workspace:'fixture',root},{taskId:'fixture',key:'fixture:start',prompt:'never send',onAdmissionLoginRequired:onAuth},
      ()=>true,vi.fn(),signal.signal);
    const denied=expect(run).rejects.toThrow();
    await vi.waitFor(async()=>expect(await readFile(log,'utf8')).toContain('auth/status'));
    signal.abort(new DOMException('Synthetic request deadline','TimeoutError'));
    await denied;
    expect(onAuth).not.toHaveBeenCalled();
    expect((await readFile(log,'utf8')).trim().split('\n')).toEqual(['initialize','auth/status']);
  }finally{signal.abort();await rm(root,{recursive:true,force:true});}
});
