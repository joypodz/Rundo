import {randomUUID} from 'node:crypto';
import {mkdtemp,mkdir,readFile,writeFile,realpath,rename,rm} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as pause} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {expect,it} from 'vitest';
import {createRuntimeApp} from '../../apps/server/src/runtime/app.ts';
import {enrollLocalRuntime} from '../../apps/server/src/runtime/local-enrollment.ts';
import {initLocalToken} from '../../packages/protocol/src/local/token.ts';

const peer=fileURLToPath(new URL('../helpers/acp-v2-session-peer.mjs',import.meta.url));
const primary='synthetic approved text',instruction='Only report the synthetic verification result; do not change files.';
const confirm=(digest:string)=>({action:'approve-primary-and-authorize-one-fallback-v1',digest});
const revoke=(digest:string)=>({action:'revoke-one-fallback-v1',digest});
type Grant={digest:string;state:string;successorId?:string;recipe:{instruction:string;sourceRevision:string;targetRevision:string};reviewExpiresAt:number};
const suite=it.skipIf(!['linux','darwin'].includes(process.platform));
async function fixture(sourceMode='rate-limit-confirmed',targetMode='one-fallback-proof'){
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-one-fallback-'))),work=join(root,'work'),log=join(root,'backup.log');
  await mkdir(work);await initLocalToken(join(root,'home'));
  const exec=await realpath(process.execPath),config={directory:join(root,'home'),port:0,tenant:'tenant',owner:'owner',
    agent:{root:work,workspace:'work',executable:exec,args:[peer,sourceMode,'durable-fixture',join(root,'primary.log')],
      handoffExitProof:true,codexFailureSignal:'air-v1'},handoff:{agentId:'alternate',policy:'same-host-unrestricted',onRateLimit:'review',
      recordRateLimitConsent:true,authorizeRateLimitFallback:true,executable:exec,args:[peer,targetMode,'durable-fixture',log]}};
  const init=await enrollLocalRuntime(config,'sqlite'); const db=new DatabaseSync(join(root,'ledger.db'));
  let at=Date.now();
  const boot=(authority:typeof init.handoffTarget)=>createRuntimeApp({owner:init.owner,ownerToken:init.ownerToken,handoffSource:init.handoffSource,localExecutionAvailable:init.localExecutionAvailable,clock:()=>at,db,driverId:'local-acp',handoffTarget:authority,hooks:{selectedEnrollment:init.selectedEnrollment,bind:init.bind,
    onText(){},reconcileResult:init.reconcileResult}});
  let runtime=boot(init.handoffTarget);
  const origin='http://127.0.0.1',path='/v1/runtime/tasks';
  function call(p:string,b?:object,over?:Record<string,string>){return runtime.app.request(origin+path+p,{method:b?'POST':'GET',
    headers:{authorization:'Bearer rundo-owner-'+init.ownerToken,origin,'content-type':'application/json',...over},body:b?JSON.stringify(b):undefined});}
  async function draft(){
    const {task}=await(await call('',{messageId:randomUUID(),text:primary})).json();
    const base='/'+task.id+'/fallback-launch',gate={approvalId:task.approval.id,actionDigest:task.approval.actionDigest};
    const args={...gate,instruction};
    const preview=await call(base+'/preview',args),ticket:Grant=await preview.json();
    expect(preview.status).toBe(200);expect(ticket.recipe.instruction).toBe(instruction);
    return {id:task.id as string,base,gate,args,ticket,hash:ticket.digest};
  }
  async function pumpUntil(done:()=>boolean|Promise<boolean>,ms=6000){
    const deadline=performance.now()+ms;
    do{await runtime.pump();if(await done())return;await pause(10);}while(performance.now()<deadline);
    throw Error('test pump timed out');
  }
  return {db,call,draft,get runtime(){return runtime;},pumpUntil,root,work,log,config,
    disable:async()=>{await runtime.close();const reg=init.handoffTarget!;runtime=boot({...reg,manual:{...reg.manual!,authorizeRateLimitFallback:undefined}});},setTime:(n:number)=>{at=n;},
    close:async()=>{await runtime.close();init.close();db.close();await rm(root,{force:true,recursive:true});}};
}

suite('private owner consent plus a sealed 429 starts one registered successor with only the prewritten bytes; v1 cannot authorize it',async()=>{
  const f=await fixture();
  try{
    const {id,base,gate,args,hash}=await f.draft(),record='/'+id+'/fallback-record';
    expect(await(await f.call(base)).json()).toEqual({state:'available'});
    const inert=await(await f.call(record+'/preview',args)).json();expect(inert.digest).not.toBe(hash);
    expect((await f.call(base+'/confirm',confirm(inert.digest))).status).toBe(409);
    expect((await f.call(base+'/confirm',{action:'approve-primary-and-record-only-v1',digest:hash})).status).toBe(400);
    expect((await f.call(base+'/confirm',confirm(hash),{origin:'https://other.invalid'})).status).toBe(403);
    expect((await f.call(base+'/confirm',confirm(hash),{authorization:'Bearer lease-token'})).status).toBe(401);
    expect(existsSync(f.log)).toBe(false);
    expect(await(await f.call(base+'/confirm',confirm(hash))).json()).toEqual({state:'armed',digest:hash});
    expect((await f.call(record+'/confirm',{action:'approve-primary-and-record-only-v1',digest:inert.digest})).status).toBe(409);
    const ordinary={...gate,decision:'approve'};
    expect((await f.call('/'+id+'/approval',ordinary)).status).toBe(200);
    await f.pumpUntil(()=>f.db.prepare("SELECT 1 FROM runtime_tasks WHERE driver_id='local-acp-handoff' AND state='succeeded'").get()!==undefined);
    const status=await(await f.call(base)).json();
    expect(status).toMatchObject({state:'spent',digest:hash,successorId:expect.any(String)});
    expect((await(await f.call('/'+id)).json()).task.handoffNext.id).toBe(status.successorId);
    expect((await(await f.call('/'+status.successorId)).json()).task).toMatchObject({state:'succeeded'});
    const next=f.db.prepare('SELECT a.id,a.action_digest,t.text,t.thread FROM runtime_approvals a JOIN runtime_tasks t ON t.id=a.task_id WHERE t.id=?').get(status.successorId)!;
    expect(next.thread).toBe('direct');expect(next.text).toBe(instruction);
    expect(next.id).not.toBe(gate.approvalId);
    expect(new Set([next.action_digest,gate.actionDigest,hash]).size).toBe(3);
    expect((await f.call(base+'/revoke',revoke(hash))).status).toBe(409);
    expect(await(await f.call(base+'/confirm',confirm(hash))).json()).toEqual(status);
    for(let tick=0;tick<3;tick++)await f.runtime.pump();
    expect((await readFile(f.log,'utf8')).trim().split('\n').map(line=>JSON.parse(line))).toEqual([
      {event:'spawn'},{event:'prompt',prompt:[{type:'text',text:instruction}]}
    ]);
  }finally{await f.close();}
});

suite('no active grant can be retrofitted, replayed after revoke, or confirmed against expired/rebound enrollment',async()=>{
  const f=await fixture();
  try{
    const a=await f.draft();
    await f.call('/'+a.id+'/approval',{...a.gate,decision:'approve'});
    expect((await f.call(a.base+'/confirm',confirm(a.hash))).status).toBe(409);
    const b=await f.draft();
    await rename(f.work,f.work+'-old');await mkdir(f.work);
    expect((await f.call(b.base+'/confirm',confirm(b.hash))).status).toBe(409);
    await rm(f.work,{recursive:true});await rename(f.work+'-old',f.work);
    expect((await f.call(b.base+'/confirm',confirm(b.hash))).status).toBe(200);
    expect(await(await f.call(b.base+'/revoke',revoke(b.hash))).json()).toMatchObject({state:'revoked'});
    expect(await(await f.call(b.base+'/confirm',confirm(b.hash))).json()).toMatchObject({state:'revoked'});
    const c=await f.draft();f.setTime(c.ticket.reviewExpiresAt);
    expect((await f.call(c.base+'/confirm',confirm(c.hash))).status).toBe(409);
    f.setTime(c.ticket.reviewExpiresAt-1000);
    expect((await f.call(c.base+'/confirm',confirm(c.hash))).status).toBe(409);
    expect(existsSync(f.log)).toBe(false);
  }finally{await f.close();}
});

suite('a generic provider failure never consumes a grant and an uncertain backup prompt is never resent',async()=>{
  for(const [source,target,shouldSpend] of [['rate-limit-usage-only','one-fallback-proof',false],['rate-limit-confirmed','one-fallback-lose-ack',true]] as const){
    const f=await fixture(source,target);
    try{
      const a=await f.draft();await f.call(a.base+'/confirm',confirm(a.hash));
      await f.pumpUntil(()=>f.db.prepare('SELECT 1 FROM runtime_acp_retirements WHERE task_id=?').get(a.id)!==undefined);
      if(shouldSpend)await f.pumpUntil(()=>existsSync(f.log)&&f.db.prepare('SELECT 1 FROM runtime_fallback_launches WHERE prompt_spent=1').get()!==undefined);
      for(let tick=0;tick<4;tick++)await f.runtime.pump();
      expect((await(await f.call(a.base)).json()).state).toBe(shouldSpend?'spent':'armed');
      if(shouldSpend){
        expect((await readFile(f.log,'utf8')).trim().split('\n').map(l=>JSON.parse(l).event)).toEqual(['spawn','prompt']);
        expect(f.db.prepare("SELECT 1 FROM runtime_tasks WHERE driver_id='local-acp-handoff' AND state='succeeded'").get()).toBeUndefined();
      }else expect(existsSync(f.log)).toBe(false);
    }finally{await f.close();}
  }
});

const assignmentOnly=`CREATE TRIGGER test_hold_backend BEFORE UPDATE OF state ON runtime_tasks
   WHEN NEW.state='submitting' AND OLD.driver_id='local-acp-handoff' BEGIN SELECT RAISE(IGNORE); END;`;
suite('feature-off, revoked and expired hosts cannot start an assigned successor, even with the generic launcher',async()=>{
  for(const scenario of ['disabled','revoke','expired','physical','paused','spend'] as const){
    const f=await fixture();
    try{
      const a=await f.draft();
      f.db.exec(assignmentOnly);expect((await f.call(a.base+'/confirm',confirm(a.hash))).status).toBe(200);
      await f.pumpUntil(()=>!!f.db.prepare("SELECT 1 FROM runtime_fallback_launches WHERE state='assigned'").get());
      const assigned=await(await f.call(a.base)).json();
      expect(assigned.successorId).toBeTypeOf('string');expect(existsSync(f.log)).toBe(false);
      f.db.exec('DROP TRIGGER test_hold_backend');
      if(scenario==='disabled'){
        await f.disable();expect((await f.call(a.base)).status).toBe(404);
      }else if(scenario==='revoke'){
        expect((await(await f.call(a.base+'/revoke',revoke(a.hash))).json()).state).toBe('revoked');
      }else if(scenario==='expired')f.setTime(Number(f.db.prepare('SELECT expires_at FROM runtime_approvals WHERE task_id=?').get(a.id)?.expires_at));
      else if(scenario==='physical'){await rename(f.work,f.work+'-old');await mkdir(f.work);}
      else if(scenario==='paused')f.db.prepare('INSERT INTO runtime_operator_controls VALUES(?,?,1,1,?)').run('tenant','owner','[]');
      else f.db.prepare('INSERT INTO runtime_spend_limits VALUES(?,?,1,1)').run('tenant','owner');
      await f.runtime.startHandoff(assigned.successorId);await f.runtime.pump();await f.runtime.pump();
      expect(existsSync(f.log)).toBe(false);
      expect(f.db.prepare('SELECT 1 FROM runtime_handoff_launch_claims WHERE successor_id=?').get(assigned.successorId)).toBeUndefined();
    }finally{await f.close();}
  }
});

suite('operator pause, changed physical workspace and expiration during handshake all fence the first ACP prompt',async()=>{
  for(const scenario of ['paused','physical','expired','spend','cancelled'] as const){
    const f=await fixture();
    try{
      const a=await f.draft();f.db.exec(assignmentOnly);
      await f.call(a.base+'/confirm',confirm(a.hash));
      await f.pumpUntil(()=>!!f.db.prepare("SELECT 1 FROM runtime_fallback_launches WHERE state='assigned'").get());
      const status=await(await f.call(a.base)).json(),hold=f.log+'.hold';
      f.db.exec('DROP TRIGGER test_hold_backend');await writeFile(hold,'hold');
      const starting=f.runtime.startHandoff(status.successorId);
      const deadline=performance.now()+3500;
      while(!existsSync(f.log)||!(await readFile(f.log,'utf8')).includes('"handshake"')){
        if(performance.now()>deadline)throw Error('handshake not observed');await pause(10);
      }
      expect((await(await f.call(a.base)).json()).state).toBe('spent');
      if(scenario==='paused')f.db.prepare('INSERT INTO runtime_operator_controls VALUES(?,?,1,1,?)').run('tenant','owner','[]');
      else if(scenario==='spend')f.db.prepare('INSERT INTO runtime_spend_limits VALUES(?,?,1,1)').run('tenant','owner');
      else if(scenario==='cancelled')await f.call('/'+status.successorId+'/cancel',{});
      else if(scenario==='expired')f.setTime(Number(f.db.prepare('SELECT expires_at FROM runtime_approvals WHERE task_id=?').get(a.id)?.expires_at));
      else {await rename(f.work,f.work+'-old');await mkdir(f.work);}
      await rm(hold);expect(await starting).toBe('unconfirmed');
      await f.runtime.pump();expect((await readFile(f.log,'utf8')).trim().split('\n').map(l=>JSON.parse(l).event)).toEqual(['spawn','handshake']);
    }finally{await f.close();}
  }
});

suite('no successor is assigned before the original retires, or when consent, budget, time or human instructions have changed',async()=>{
  for(const mode of ['revoked','expired','pending-human','pause','spend','rollback'] as const){
    const f=await fixture('rate-limit-queued');
    try{
      const a=await f.draft();await f.call(a.base+'/confirm',confirm(a.hash));
      await f.pumpUntil(()=>f.db.prepare("SELECT 1 FROM runtime_tasks WHERE id=? AND state='running'").get(a.id)!==undefined);
      expect(f.db.prepare('SELECT 1 FROM runtime_handoffs WHERE source_id=?').get(a.id)).toBeUndefined();
      if(mode==='pause')f.db.prepare('INSERT INTO runtime_operator_controls VALUES(?,?,1,1,?)').run('tenant','owner','[]');
      else if(mode==='spend')f.db.prepare('INSERT INTO runtime_spend_limits VALUES(?,?,1,1)').run('tenant','owner');
      else if(mode==='expired')f.setTime(Number(f.db.prepare('SELECT expires_at FROM runtime_approvals WHERE task_id=?').get(a.id)?.expires_at));
      else if(mode==='revoked')await f.call(a.base+'/revoke',revoke(a.hash));
      else if(mode==='pending-human'){
        const human=await f.call('/'+a.id+'/followups',{requestId:randomUUID(),mode:'queue',text:'Wait for my review first.'});
        expect(human.status).toBe(201);
      }else f.db.exec("CREATE TRIGGER test_refuse_grant BEFORE UPDATE OF state ON runtime_fallback_launches WHEN NEW.state='assigned' BEGIN SELECT RAISE(IGNORE); END");
      await writeFile(join(f.root,'primary.log.release'),'release');
      await f.pumpUntil(()=>f.db.prepare("SELECT 1 FROM runtime_tasks WHERE id=? AND state='failed'").get(a.id)!==undefined);
      for(let n=0;n<3;n++)await f.runtime.pump();
      const granted=await(await f.call(a.base)).json();
      expect(granted.state).toBe(mode==='revoked'?'revoked':'armed');expect(granted.successorId).toBeUndefined();
      if(mode==='revoked'){// Ordinary (separately approved) review may still be proposed, but cannot inherit the reviewed bytes.
        const other=f.db.prepare("SELECT a.state,t.text FROM runtime_tasks t JOIN runtime_approvals a ON a.task_id=t.id WHERE t.driver_id='local-acp-handoff'").get();
        if(other){expect(other.state).toBe('pending');expect(other.text).not.toBe(instruction);}
      }else expect(f.db.prepare("SELECT 1 FROM runtime_tasks WHERE driver_id='local-acp-handoff'").get()).toBeUndefined();
      expect(existsSync(f.log)).toBe(false);
    }finally{await f.close();}
  }
});
