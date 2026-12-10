import {randomUUID} from 'node:crypto';
import {mkdir,mkdtemp,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath} from 'node:url';
import {expect,it,vi} from 'vitest';
import {createRuntimeApp} from '../../apps/server/src/runtime/app.ts';
import {enrollLocalRuntime} from '../../apps/server/src/runtime/local-enrollment.ts';
import {initialPromptWithRules} from '../../packages/core/src/session/initial-rules.ts';
import {SqliteRuntimeLedger} from '../../packages/db/src/runtime/ledger.ts';
import {initLocalToken} from '../../packages/protocol/src/local/token.ts';

const peer=fileURLToPath(new URL('../helpers/acp-v2-rule-enrollment-peer.mjs',import.meta.url)),owner={tenant:'fixture',actor:'owner'};
const one='Use private project terminology.',two='Keep diffs small.',instruction='Inspect the example.';
const expected=initialPromptWithRules(instruction,[{body:one}],[{body:two}]);
it.skipIf(!['linux','darwin'].includes(process.platform))('owner Web approvals survive restart only on the approved physical registration; check again immediately before sending',async()=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-physical-rule-'))),home=join(root,'home'),dbPath=join(root,'state.sqlite');
  const a=join(root,'one'),b=join(root,'other'),log=join(root,'wire'),hold=join(root,'pause');
  let clock=Date.now(),stop:(()=>Promise<void>)|undefined,pumping:Promise<number>|undefined;
  try{
    await initLocalToken(home);await mkdir(a);await mkdir(b);const executable=await realpath(process.execPath);
    async function boot(workspace:string){
      const reg=await enrollLocalRuntime({owner:owner.actor,tenant:owner.tenant,directory:home,port:0,memories:true,
        agent:{root:workspace,workspace:'same-visible-name',executable,args:[peer,log,hold]}});
      const db=new DatabaseSync(dbPath),app=createRuntimeApp({db,clock:()=>clock,owner,ownerToken:reg.ownerToken,driverId:'local-acp',
        memoryWorkspace:reg.memoryWorkspace,acpOptionSource:reg.acpOptionSource,hooks:{bind:reg.bind,selectedEnrollment:reg.selectedEnrollment,onText(){},reconcileResult:reg.reconcileResult}});
      stop=async()=>{await app.close();reg.close();db.close();};
      const call=(path:string,body?:object)=>app.app.request('/v1/runtime/tasks'+path,{method:body?'POST':'GET',
        headers:{authorization:'Bearer rundo-owner-'+reg.ownerToken,'content-type':'application/json'},body:body?JSON.stringify(body):undefined});
      return {app,call,reg};
    }
    let server=await boot(a);
    const approve=async(id:string)=>{const {task}=await(await server.call('/'+id)).json();return server.call('/'+id+'/approval',{
      approvalId:task.approval.id,actionDigest:task.approval.actionDigest,decision:'approve'});};
    const logs=async()=>((await readFile(log,'utf8').catch(()=>''))||'').trim().split('\n').filter(Boolean).map(s=>JSON.parse(s));
    await server.call('/memories/global',{body:one});await server.call('/memories',{body:two});
    const body={messageId:randomUUID(),text:instruction};
    const first=await(await server.call('',body)).json(),id=first.task.id,gate=first.task.approval;
    expect((await(await server.call('/'+id)).json()).task.promptReview).toEqual({text:expected,actionDigest:gate.actionDigest});
    expect((await approve(id)).status).toBe(200);await stop!();stop=undefined;
    const changed=await boot(b);expect(changed.reg.selectedEnrollment.workspace).toBe(server.reg.selectedEnrollment.workspace);
    expect(changed.reg.selectedEnrollment.configurationRevision).not.toBe(server.reg.selectedEnrollment.configurationRevision);
    server=changed;
    expect((await(await server.call('/'+id)).json()).task.privateRulesUnavailable).toBe(true);
    expect((await approve(id)).status).toBe(200);expect(await changed.app.pump()).toBe(0);expect(await logs()).toEqual([]);
    const replay=await(await server.call('',body)).json();expect(replay.task.approval.id).toBe(gate.id);
    expect(replay.task.approval.actionDigest).toBe(gate.actionDigest);
    const old=new DatabaseSync(dbPath);
    try{
      // Mimic an older runner's UPDATE on its own connection, not just a new scheduler's SQL filter.
      expect(old.prepare("UPDATE runtime_tasks SET state='submitting' WHERE id=? AND state='queued'").run(id).changes).toBe(0);
      expect(new SqliteRuntimeLedger(old).begin(owner,id)).toBe(false);
    }finally{old.close();}
    await stop!();stop=undefined;server=await boot(a);
    await vi.waitFor(async()=>{await server.app.pump();expect((await(await server.call('/'+id)).json()).task.state).toBe('succeeded');},{timeout:6000});
    expect((await logs()).filter(x=>x.method==='session/prompt')).toEqual([{method:'session/prompt',text:expected,model:'brisk',effort:'low'}]);
    await writeFile(log+'.catalog-deep','catalog');
    const discovered=await server.call('/acp-options',{});expect(discovered.status).toBe(200);await rm(log+'.catalog-deep');
    const {catalogId}=await discovered.json(),model={configId:'engine',value:'deep'},effort={configId:'depth',value:'high'};
    const selected=await server.call('',{...body,messageId:randomUUID(),acpChoice:{catalogId,model,effort}});expect(selected.status).toBe(201);
    const selectedId=(await selected.json()).task.id;
    expect((await approve(selectedId)).status).toBe(200);
    await vi.waitFor(async()=>{await server.app.pump();expect((await(await server.call('/'+selectedId)).json()).task.state).toBe('succeeded');},{timeout:6000});
    expect((await logs()).filter(x=>x.method==='session/prompt').at(-1)).toEqual({method:'session/prompt',text:expected,model:'deep',effort:'high'});
    expect((await logs()).filter(x=>x.method==='session/set_config_option').map(x=>x.configId)).toEqual(['engine','depth']);
    const before=(await logs()).filter(x=>x.method==='session/new').length;
    // Revoke the unspent gate after session/new but before the wire prompt. No wall-clock sleeps.
    const next=await(await server.call('',{...body,messageId:randomUUID()})).json();
    expect((await approve(next.task.id)).status).toBe(200);await writeFile(hold,'hold');
    pumping=server.app.pump();
    await vi.waitFor(async()=>expect((await logs()).filter(x=>x.method==='session/new')).toHaveLength(before+1),{timeout:4000});
    clock+=901_000;await rm(hold);await pumping;pumping=undefined;
    expect((await logs()).filter(x=>x.method==='session/prompt')).toHaveLength(2);
  }finally{
    await rm(hold,{force:true});await pumping?.catch(()=>{});await stop?.();await rm(root,{recursive:true,force:true});
  }
});

it('fails closed for historical unfenced approvals; no-rule rows still take the ordinary path and failed transactions cannot leave an open permit',()=>{
  const db=new DatabaseSync(':memory:'),enrollment={workspace:'project',configurationRevision:'b'.repeat(64)};
  const newEvent=()=>({channel:'web' as const,installation:'runtime',thread:'direct',messageId:randomUUID(),text:'hello'});
  try{
    const noPin=new SqliteRuntimeLedger(db),bound=new SqliteRuntimeLedger(db,Date.now,undefined,{...owner,...enrollment});
    const session={workspace:'project',mode:'direct' as const,applyMemories:true};
    const approve=(ledger:SqliteRuntimeLedger,t:ReturnType<SqliteRuntimeLedger['receive']>['task'])=>
      ledger.decideApproval(owner,t.id,{approvalId:t.approval!.id,actionDigest:t.approval!.actionDigest,decision:'approve'});
    const empty=bound.receive(owner,newEvent(),'local-acp',900_000,session).task;
    approve(bound,empty);expect(noPin.begin(owner,empty.id)).toBe(true);
    const plain=bound.receive(owner,newEvent(),'local-acp').task;
    approve(bound,plain);expect(noPin.begin(owner,plain.id)).toBe(true);
    bound.addMemoryRule(owner,'project','Owner rule');
    const no= noPin.receive(owner,newEvent(),'local-acp',900_000,session).task;
    expect(()=>approve(bound,no)).toThrow(); // never bind a historical receipt to this physical registration
    db.prepare("UPDATE runtime_approvals SET state='approved' WHERE task_id=?").run(no.id);
    expect(bound.beginForEnrollment(owner,no.id,enrollment)).toBe(false);
    expect(db.prepare("UPDATE runtime_tasks SET state='submitting' WHERE id=?").run(no.id).changes).toBe(0);
    const pinned=bound.receive(owner,newEvent(),'local-acp',900_000,session).task;approve(bound,pinned);
    db.exec("CREATE TRIGGER simulated_store_failure AFTER UPDATE OF state ON runtime_tasks WHEN NEW.state='submitting' BEGIN SELECT RAISE(ABORT,'interrupted'); END;");
    expect(()=>bound.beginForEnrollment(owner,pinned.id,enrollment)).toThrow();
    expect(db.prepare('SELECT permit FROM runtime_rule_enrollments WHERE task_id=?').get(pinned.id)?.permit).toBe(0);
    db.exec('DROP TRIGGER simulated_store_failure');
    expect(bound.begin(owner,pinned.id)).toBe(false);expect(bound.beginForEnrollment(owner,pinned.id,enrollment)).toBe(true);
    const consume=()=>bound.consumeRulePrompt(owner,pinned.id,pinned.approval!.id,pinned.approval!.actionDigest,enrollment);
    expect(consume()).toBe(true);expect(consume()).toBe(false);
  }finally{db.close();}
});
