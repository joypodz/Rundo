import {randomUUID} from 'node:crypto';
import {lstat,mkdir,mkdtemp,realpath,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {expect,it,vi} from 'vitest';
import {createRuntimeApp} from '../../apps/server/src/runtime/app.ts';
import {startLocalRuntime} from '../../apps/server/src/runtime/local.ts';
import type {HandoffRuntimeRegistration} from '../../apps/server/src/runtime/handoff-acp-worker.ts';
import {initLocalToken,readLocalToken} from '../../packages/protocol/src/local/token.ts';
import {SqliteRuntimeLedger} from '../../packages/db/src/runtime/ledger.ts';

const base='/v1/runtime/tasks',token='a'.repeat(64),owner={tenant:'tenant',actor:'owner'},enrollment={workspace:'work',configurationRevision:'1'.repeat(64)};
const text='synthetic approved text',instruction='Report the outstanding checks without repeating any changes.';
const sendBody=(body:unknown)=>JSON.stringify(body),confirm=(digest:string)=>({action:'approve-primary-and-record-only-v1',digest}),
  revoke=(digest:string)=>({action:'revoke-record-only-v1',digest});
const auth=(t:string,url:string)=>({authorization:'Bearer rundo-owner-'+t,origin:url,'content-type':'application/json'});
const peer=fileURLToPath(new URL('../helpers/acp-v2-session-peer.mjs',import.meta.url));
type Row={id:string;approval:{id:string;actionDigest:string;state:string};state:string;handoffNext?:{id:string}};

it('isolates a private record per task and owner; only initial approval can write it; replay and revocation survive reconnect',async()=>{
  const root=await mkdtemp(join(tmpdir(),'rundo-fallback-record-')),file=join(root,'state.db');
  const db=new DatabaseSync(file),other=new DatabaseSync(file),runs:Array<ReturnType<typeof createRuntimeApp>>=[];
  const bind=vi.fn(async()=>undefined);let available=true,now=1_000_000;
  const target={agent:{cwd:root,executable:process.execPath,args:[]},grant:{owner:owner.actor,workspace:enrollment.workspace,root},
    agentId:'alternate',driverId:'local-acp-handoff',revision:'2'.repeat(64),enforcedAccess:'unrestricted' as const,current:()=>available};
  function boot(store:DatabaseSync,enabled=true,actor=owner,revision=enrollment.configurationRevision){
    const reg={...enrollment,configurationRevision:revision};
    const handoff:HandoffRuntimeRegistration={driverId:target.driverId,manual:{targets:[{id:target.agentId,label:'Alternate'}],
        recordRateLimitConsent:enabled?true:undefined,rateLimitTarget:target.agentId,
        source:(s,r)=>available&&s.owner===actor.actor&&r===reg.configurationRevision?{agentId:'primary',access:'unrestricted'}:undefined},
      lookupTarget:(s,id)=>available&&s.owner===owner.actor&&s.workspace===enrollment.workspace&&id===target.agentId?target:undefined};
    const runtime=createRuntimeApp({db:store,owner:actor,ownerToken:token,driverId:'local-acp',clock:()=>now,
      memoryWorkspace:enrollment.workspace,handoffSource:reg,handoffTarget:handoff,hooks:{selectedEnrollment:reg,bind,onText(){}}});
    runs.push(runtime);
    const url='http://127.0.0.1';
    return (path:string,body?:object,headers:Record<string,string>={},host=url)=>runtime.app.request(host+base+path,{
      method:body?'POST':'GET',headers:{...auth(token,host),...headers},body:body?sendBody(body):undefined});
  }
  try{
    const off=boot(db,false);
    expect((await off('/'+randomUUID()+'/fallback-record')).status).toBe(404);
    expect(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='runtime_fallback_consent_records'").get()).toBeUndefined();
    const a=boot(db),b=boot(other),stranger=boot(other,true,{...owner,actor:'other'}),count=()=>
      db.prepare('SELECT count(*) n FROM runtime_fallback_consent_records').get()?.n;
    async function create(){
      const {task}=await (await a('',{messageId:randomUUID(),text})).json() as {task:Row};
      const root='/'+task.id,record=root+'/fallback-record',gate={approvalId:task.approval.id,actionDigest:task.approval.actionDigest};
      return {root,record,gate,body:{...gate,instruction},primary:{...gate,decision:'approve'}};
    }
    const x=await create(),preview=await a(x.record+'/preview',x.body),review=await preview.json();
    expect(preview.status).toBe(200);
    expect(review).toMatchObject({recordOnly:true,backupCanStart:false,recipe:{instruction,targetAgentId:'alternate',context:'none',
      sourceActionDigest:x.gate.actionDigest,sourceModel:'agent-default',targetModel:'agent-default',access:'unrestricted'}});
    expect(review.disclosure).toMatch(/升级后也不能/);expect(JSON.stringify(review)).not.toContain(root);
    expect(count()).toBe(0);expect(bind).not.toHaveBeenCalled();
    for(const [headers,status] of [[{origin:'https://other.example'},403],[{origin:''},403],[{authorization:'Bearer device-token'},401],
      [{'sec-fetch-site':'cross-site'},403]] as const)
      expect((await a(x.record+'/confirm',confirm(review.digest),headers as Record<string,string>)).status).toBe(status);
    expect((await a(x.record+'/confirm',confirm(review.digest),{},'https://public.example')).status).toBe(403);
    expect((await stranger(x.record+'/preview',x.body)).status).toBe(409);
    expect((await a(x.root+'/approval',{...x.primary,fallback:true})).status).toBe(400);
    expect((await b(x.root+'/approval',x.primary)).status).toBe(200);
    expect((await a(x.record+'/confirm',confirm(review.digest))).status).toBe(409);expect(count()).toBe(0);

    const y=await create(),yr=await(await a(y.record+'/preview',y.body)).json();
    available=false;expect((await a(y.record+'/confirm',confirm(yr.digest))).status).toBe(409);
    expect((await(await a(y.root)).json()).task.approval.state).toBe('pending');available=true;
    // Fault AFTER the insert but before the primary state transition: the whole record must roll back.
    db.exec("CREATE TRIGGER fail_primary BEFORE UPDATE OF state ON runtime_approvals BEGIN SELECT RAISE(IGNORE); END;");
    expect((await a(y.record+'/confirm',confirm(yr.digest))).status).toBe(409);expect(count()).toBe(0);
    db.exec('DROP TRIGGER fail_primary');
    expect((await a(y.record+'/confirm',confirm(yr.digest))).status).toBe(200);
    expect((await(await b(y.record+'/confirm',confirm(yr.digest))).json())).toMatchObject({state:'recorded',backupCanStart:false});
    expect((await b(y.root+'/approval',y.primary)).status).toBe(200);
    expect((await(await b(y.root)).text())).not.toContain(instruction);
    expect((await stranger(y.record)).status).toBe(404);
    expect((await b(y.record+'/revoke',revoke('f'.repeat(64)))).status).toBe(404);
    available=false;for(let n=0;n<2;n++)expect((await(await b(y.record+'/revoke',revoke(yr.digest))).json()).state).toBe('revoked');
    expect((await(await a(y.record+'/confirm',confirm(yr.digest))).json()).state).toBe('revoked');available=true;
    const row=db.prepare('SELECT recipe,purpose FROM runtime_fallback_consent_records').get();
    expect(JSON.parse(String(row?.recipe))).toEqual(yr.recipe);
    expect(row?.purpose).toBe('record-only/v1');
    const reopened=new DatabaseSync(file);
    try{const again=boot(reopened);expect((await(await again(y.record+'/confirm',confirm(yr.digest))).json()).state).toBe('revoked');}
    finally{await runs.pop()!.close();reopened.close();}

    const race=await create(),rr=await(await a(race.record+'/preview',race.body)).json();
    const [normal,dual]=await Promise.all([b(race.root+'/approval',race.primary),a(race.record+'/confirm',confirm(rr.digest))]);
    expect(normal.status).toBe(200);expect([200,409]).toContain(dual.status);
    expect((await b(race.record)).status).toBe(dual.status===200?200:404);
    const timeout=await create(),tr=await(await a(timeout.record+'/preview',timeout.body)).json();
    now=tr.reviewExpiresAt;expect((await a(timeout.record+'/confirm',confirm(tr.digest))).status).toBe(409);
    now-=2000;expect((await a(timeout.record+'/confirm',confirm(tr.digest))).status).toBe(409);
    const wrong=await create(),wr=await(await a(wrong.record+'/preview',wrong.body)).json();
    db.prepare("UPDATE runtime_session_nodes SET workspace='new-scope' WHERE task_id=?").run(wrong.root.slice(1));
    expect((await a(wrong.record+'/confirm',confirm(wr.digest))).status).toBe(409);
    // Private rules pinned to a different physical registration cannot be approved by this route.
    const rules=new SqliteRuntimeLedger(db);rules.addMemoryRule(owner,enrollment.workspace,'a private source rule');
    const privateTask=await create(),rebound=boot(other,true,owner,'3'.repeat(64));
    expect((await rebound(privateTask.record+'/preview',privateTask.body)).status).toBe(409);
    expect((await rebound(privateTask.root+'/approval',privateTask.primary)).status).toBe(409);
    for(const kind of ['im','selected'] as const){
      const im=kind==='im',t=rules.receive(owner,{channel:im?'slack':'web',installation:im?'fixture':'runtime',thread:'direct',
        messageId:randomUUID(),text},'local-acp',900_000,{workspace:'work',mode:'direct',...(im?{}:{acpSelection:{v:1 as const,
          configurationRevision:enrollment.configurationRevision,model:{configId:'model',value:'selected'}}})}).task;
      expect((await a('/'+t.id+'/fallback-record/preview',{approvalId:t.approval!.id,actionDigest:t.approval!.actionDigest,instruction})).status).toBe(409);
    }
    expect(bind).not.toHaveBeenCalled();
  }finally{for(const r of runs)await r.close();db.close();other.close();await rm(root,{recursive:true,force:true});}
});

it.skipIf(!['linux','darwin'].includes(process.platform))('a recorded receipt cannot run the fallback even after a negotiated and retired synthetic 429',async()=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-fallback-native-'))),home=join(root,'home'),work=join(root,'work'),log=join(root,'backup.log');
  let runtime:Awaited<ReturnType<typeof startLocalRuntime>>|undefined;
  try{
    await mkdir(work);await initLocalToken(home);
    const executable=await realpath(process.execPath),config={directory:home,...{tenant:owner.tenant,owner:owner.actor},port:0,
      agent:{root:work,workspace:'work',executable,args:[peer,'rate-limit-confirmed','durable-fixture',join(root,'source.log')],
        handoffExitProof:true,codexFailureSignal:'air-v1'},handoff:{agentId:'alternate',policy:'same-host-unrestricted',onRateLimit:'review',
        recordRateLimitConsent:true,executable,args:[peer,'handoff-rate-target','durable-fixture',log]}};
    runtime=await startLocalRuntime(config);
    const url=runtime.url,t=await readLocalToken(home),signal=AbortSignal.timeout(20_000);
    const call=(p:string,b?:object)=>fetch(url+base+p,{method:b?'POST':'GET',headers:auth(t,url),body:b?JSON.stringify(b):undefined,signal});
    const {task}=await(await call('',{messageId:randomUUID(),text})).json() as {task:Row},r='/'+task.id+'/fallback-record';
    const review=await(await call(r+'/preview',{approvalId:task.approval.id,actionDigest:task.approval.actionDigest,instruction})).json();
    expect(review.digest).toMatch(/^[0-9a-f]{64}$/);expect((await(await call('/'+task.id)).json()).task.approval.state).toBe('pending');
    expect((await call(r+'/confirm',confirm(review.digest))).status).toBe(200);
    let state:Row;
    do{await delay(20,undefined,{signal});state=(await(await call('/'+task.id)).json()).task;}while(!state.handoffNext);
    expect(state.state).toBe('failed');
    const successor=(await(await call('/'+state.handoffNext.id)).json()).task;
    expect(successor.approval.state).toBe('pending');
    expect(JSON.stringify(successor)).not.toContain(instruction);await expect(lstat(log)).rejects.toMatchObject({code:'ENOENT'});
    expect((await(await call(r)).json()).state).toBe('recorded');
  }finally{await runtime?.close();await rm(root,{recursive:true,force:true});}
},30_000);
