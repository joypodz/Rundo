import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {lstat,mkdtemp,readFile,realpath,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {expect,it,vi} from 'vitest';
import {SqliteRuntimeLedger} from '../../packages/db/src/runtime/ledger.ts';
import {SqliteRuntimeArtifacts} from '../../packages/db/src/runtime/artifacts.ts';
import {handoffSession,type HandoffAdmission,type HandoffRequest} from '../../packages/core/src/index.ts';
import {createRuntimeApp} from '../../apps/server/src/runtime/app.ts';
import {listenRuntimeLoopback} from '../../apps/server/src/runtime/loopback.ts';
import type {EnrolledHandoffTarget} from '../../apps/server/src/runtime/handoff-acp-worker.ts';

const owner={tenant:'fixture',actor:'owner'},scope={tenant:owner.tenant,owner:owner.actor,threadId:'direct',workspace:'acp-handoff'};
const oldRevision='a1'.repeat(32),nextRevision='b2'.repeat(32);
const instruction='synthetic approved text',reviewedSummary='confirmed prior context';
const peer=fileURLToPath(new URL('../helpers/acp-v2-session-peer.mjs',import.meta.url));
const regularDriver='agent-a',targetDriver='agent-b';
type Mode='handoff-proof'|'handoff-cancel'|'handoff-lose-ack';

async function scenario(mode:Mode,test:(value:Awaited<ReturnType<typeof setup>>) => Promise<void>){
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-acp-handoff-runtime-')));
  const db=new DatabaseSync(join(root,'state.sqlite'));
  const running:ReturnType<typeof createRuntimeApp>[]=[];
  try{await test(await setup(root,db,mode,running));}
  finally{await Promise.all(running.map(runtime=>runtime.close()));db.close();await rm(root,{recursive:true,force:true});}
}
async function setup(root:string,db:DatabaseSync,mode:Mode,running:ReturnType<typeof createRuntimeApp>[]){
  const executable=await realpath(process.execPath),log=join(root,'calls.jsonl');
  const ledger=new SqliteRuntimeLedger(db);
  const old=ledger.receive(owner,{channel:'web',installation:'runtime',thread:scope.threadId,
    messageId:randomUUID(),text:'old instruction never sent to target'},regularDriver,900_000,{workspace:scope.workspace,mode:'direct'}).task;
  ledger.decideApproval(owner,old.id,{approvalId:old.approval!.id,actionDigest:old.approval!.actionDigest,decision:'approve'});
  expect(ledger.begin(owner,old.id)).toBe(true);
  ledger.attach(owner,old.id,'old-attempt');
  const savedRev=ledger.handoffRevision(owner,old.id)!;
  const artifact=new SqliteRuntimeArtifacts(db,ledger).save(owner,old.id,{name:'notes.txt',text:'private attachment body'})!;
  const request:HandoffRequest={requestId:randomUUID(),reason:'manual',source:{
    scope,sessionId:old.id,agentId:regularDriver,attemptId:'old-attempt',configurationRevision:oldRevision,
    revision:savedRev,access:'read',publicSummary:reviewedSummary,artifacts:[{id:artifact.id,sha256:artifact.sha256}],
  },target:{scope,agentId:targetDriver,configurationRevision:nextRevision,access:'read'},nextInstruction:instruction};
  const result=await handoffSession(request,ledger.handoffPort(owner,{admission:plan=>({
    reviewedDigest:plan.digest,source:{scope,sessionId:old.id,attemptId:'old-attempt',agentId:regularDriver,driverId:regularDriver,configurationRevision:oldRevision,access:'read'},
    target:{scope,agentId:targetDriver,driverId:targetDriver,configurationRevision:nextRevision,maximumAccess:'read',enforcedAccess:'read'},
  } satisfies HandoffAdmission),retire:async()=>{
    expect(ledger.recordFinal(owner,old.id,'old-attempt',{state:'succeeded',summary:'source finished'})).toBe(true);
    expect(ledger.applyFinal(owner,old.id)).toBe(true);
    expect(ledger.recordAcpRetirement(owner,{owner:owner.actor,workspace:scope.workspace,runId:old.id,
      externalId:'old-attempt',sessionId:'old-wire-session',receiptId:randomUUID(),processGroupGone:true,backgroundClear:true,
      sourceConfigurationRevision:oldRevision})).toBe(true);
    return ledger.acpRetirement(owner,old.id);
  }}));
  if(result.state!=='queued')throw Error('Fixture missing queued handoff');
  const id=result.receipt.successorId;
  let registered:EnrolledHandoffTarget={driverId:targetDriver,agentId:targetDriver,revision:nextRevision,
    enforcedAccess:'read',grant:{owner:owner.actor,workspace:scope.workspace,root},
    agent:{executable,cwd:root,args:[peer,mode,id+':start',log]},current:()=>true};
  const runtime=(enabled=true,dispatchApproved=false)=>{
    const instance=createRuntimeApp({db,owner,ownerToken:'ab'.repeat(32),driverId:regularDriver,
      hooks:{async bind(){return undefined;},onText(){}},
      handoffTarget:enabled?{driverId:targetDriver,dispatchApproved,lookupTarget:(who,agentId)=>
        who.tenant===scope.tenant&&who.owner===scope.owner&&who.workspace===scope.workspace&&agentId===targetDriver?registered:undefined}:undefined,
    });
    running.push(instance);
    return instance;
  };
  const approve=()=>{
    const gate=ledger.get(owner,id)!.approval!;
    ledger.decideApproval(owner,id,{approvalId:gate.id,actionDigest:gate.actionDigest,decision:'approve'});
  };
  const calls=async()=>JSON.parse('['+(await readFile(log,'utf8')).trim().split('\n').join(',')+']') as
    Array<{event:'spawn'|'prompt'|'cancel';prompt?:Array<{type:string;text:string}>}>;
  return {runtime,ledger,id,sourceId:old.id,artifact,log,approve,calls,db,changeRevision(){registered={...registered,revision:'c3'.repeat(32)};},
    resetRevision(){registered={...registered,revision:nextRevision};}};
}

it.skipIf(!['linux','darwin'].includes(process.platform))('starts an approved successor on a distinct enrolled runner and saves output and exit proof',()=>scenario('handoff-proof',async s=>{
  const a=s.runtime(),b=s.runtime();
  expect(await a.startHandoff(s.id)).toBe('not-started'); // No approval.
  s.approve();
  expect(await s.runtime(false).startHandoff(s.id)).toBe('not-started');
  s.changeRevision();
  expect(await a.startHandoff(s.id)).toBe('not-started');
  await expect(lstat(s.log)).rejects.toMatchObject({code:'ENOENT'});
  s.resetRevision();
  const attempts=await Promise.all([a.startHandoff(s.id),b.startHandoff(s.id)]);
  expect(attempts.sort()).toEqual(['attached','not-started']);
  await vi.waitFor(async()=>{
    await a.pump();await b.pump();
    expect(s.ledger.get(owner,s.id)?.state).toBe('succeeded');
    expect(s.ledger.acpRetirement(owner,s.id)?.sourceConfigurationRevision).toBe(nextRevision);
  },{timeout:3000});
  const events=await s.calls();
  expect(events.map(x=>x.event)).toEqual(['spawn','prompt']);
  const prompt=events[1]?.prompt;
  expect(prompt?.[0]).toEqual({type:'text',text:instruction});
  const context=prompt?.[1]?.text.split('\n')[1];
  expect(JSON.parse(context??'')).toEqual({summary:reviewedSummary,artifacts:[{id:s.artifact.id,sha256:s.artifact.sha256}]});
  expect(JSON.stringify(prompt)).not.toMatch(/private attachment body|old instruction/);
  expect(s.ledger.readOutput(owner,s.id,0)).toMatchObject([{text:'fixture output'}]);
  expect(await s.runtime().startHandoff(s.id)).toBe('not-started');
}));

it.skipIf(!['linux','darwin'].includes(process.platform))('does not retry an approved handoff after transport loses the start receipt',()=>scenario('handoff-lose-ack',async s=>{
  const a=s.runtime();
  s.approve();
  expect(await a.startHandoff(s.id)).toBe('unconfirmed');
  expect(s.ledger.get(owner,s.id)).toMatchObject({state:'submitting',externalId:null});
  await a.close();
  expect(await s.runtime().startHandoff(s.id)).toBe('not-started');
  expect((await s.calls()).map(x=>x.event)).toEqual(['spawn','prompt']);
  s.ledger.flagCancel(owner,s.id);
  expect(s.ledger.get(owner,s.id)?.state).toBe('submitting');
}),8000);

it.skipIf(!['linux','darwin'].includes(process.platform))('delivers cancellation only to the original attached successor',()=>scenario('handoff-cancel',async s=>{
  const a=s.runtime(),b=s.runtime();
  s.approve();
  expect(await a.startHandoff(s.id)).toBe('attached');
  await vi.waitFor(()=>expect(s.ledger.readOutput(owner,s.id,0)).not.toEqual([]));
  expect((await a.app.request('/v1/runtime/tasks/'+s.id+'/cancel',{method:'POST',headers:{authorization:'Bearer rundo-owner-'+'ab'.repeat(32)}})).status).toBe(200);
  await b.pump();
  expect(s.ledger.get(owner,s.id)?.state).toBe('cancel_requested');
  expect((await s.calls()).map(x=>x.event)).toEqual(['spawn','prompt']);
  await vi.waitFor(async()=>{await a.pump();expect(s.ledger.get(owner,s.id)?.state).toBe('cancelled');},{timeout:3000});
  expect((await s.calls()).map(x=>x.event)).toEqual(['spawn','prompt','cancel']);
}));


it.skipIf(!['linux','darwin'].includes(process.platform))('opt-in dispatch honors approval and the owner pause switch before starting a process',()=>scenario('handoff-proof',async s=>{
  const manual=s.runtime();
  const auto=s.runtime(true,true);
  const controls='/v1/runtime/tasks/operator-controls';
  const setPause=(pauseStarts:boolean,revision:number)=>auto.app.request(controls,{method:'PUT',
    headers:{authorization:'Bearer rundo-owner-'+'ab'.repeat(32),'content-type':'application/json'},
    body:JSON.stringify({pauseStarts,revision,pausedChannels:[]}),
  });
  await auto.pump(); // Approval still pending.
  expect(s.ledger.get(owner,s.id)?.approval?.state).toBe('pending');
  s.approve();
  expect((await setPause(true,0)).status).toBe(200);
  await auto.pump();
  expect(s.ledger.get(owner,s.id)?.state).toBe('queued');
  await expect(lstat(s.log)).rejects.toMatchObject({code:'ENOENT'});
  expect((await setPause(false,1)).status).toBe(200);
  await manual.pump(); // Merely registering a target does not enable automatic dispatch.
  expect(s.ledger.get(owner,s.id)?.state).toBe('queued');
  await auto.pump();
  await vi.waitFor(async()=>{await auto.pump();expect(s.ledger.get(owner,s.id)?.state).toBe('succeeded');},{timeout:3000});
  expect((await s.calls()).map(x=>x.event)).toEqual(['spawn','prompt']);
}));


it.skipIf(!['linux','darwin'].includes(process.platform))('lets only the authenticated workbench review and approve a sealed linked successor',()=>scenario('handoff-proof',async s=>{
  const app=s.runtime(true,true),base='/v1/runtime/tasks';
  const auth={'authorization':'Bearer rundo-owner-'+'ab'.repeat(32),'content-type':'application/json'};
  const get=(path:string)=>app.app.request(base+path,{headers:auth});
  const decide=(approvalId:string,actionDigest:string)=>app.app.request(base+'/'+s.id+'/approval',{method:'POST',
    headers:auth,body:JSON.stringify({approvalId,actionDigest,decision:'approve'}),
  });
  expect((await app.app.request(base+'/'+s.id)).status).toBe(401);
  expect((await s.runtime(false).app.request(base+'/'+s.id,{headers:auth})).status).toBe(404);
  const orphan=s.ledger.receive(owner,{channel:'web',installation:'runtime',thread:'direct',
    messageId:randomUUID(),text:'ordinary task with matching driver label only'},targetDriver).task;
  expect((await get('/'+orphan.id)).status).toBe(404);
  expect((await (await get('')).json()).items.map((item:{id:string})=>item.id)).not.toContain(orphan.id);
  expect((await (await get('')).json()).items.find((item:{id:string})=>item.id===s.id)).toMatchObject({lane:'attention',attention:'task'});
  expect((await (await get('/'+s.sourceId)).json()).task.handoffNext).toEqual({id:s.id,state:'queued'});
  const task=(await (await get('/'+s.id)).json()).task;
  expect(task).toMatchObject({handoff:true,promptReview:{text:instruction,actionDigest:task.approval.actionDigest},
    handoffReview:{summary:reviewedSummary,target:targetDriver,access:'read',artifactCount:1}});
  expect(JSON.stringify(task)).not.toMatch(/private attachment body|old instruction|b2b2b2b2/);
  const {context_json}=s.db.prepare('SELECT context_json FROM runtime_handoffs WHERE successor_id=?').get(s.id)!;
  s.db.prepare("UPDATE runtime_handoffs SET context_json='{}' WHERE successor_id=?").run(s.id);
  expect((await (await get('/'+s.id)).json()).task.handoffReview).toBeUndefined();
  expect((await decide(task.approval.id,task.approval.actionDigest)).status).toBe(409);
  await expect(lstat(s.log)).rejects.toMatchObject({code:'ENOENT'});
  s.db.prepare('UPDATE runtime_handoffs SET context_json=? WHERE successor_id=?').run(context_json??null,s.id);
  expect((await decide(task.approval.id,task.approval.actionDigest)).status).toBe(200);
  await vi.waitFor(async()=>{
    await app.pump();
    expect((await (await get('/'+s.id)).json()).task.state).toBe('succeeded');
  },{timeout:3000});
  expect((await (await get('/'+s.sourceId)).json()).task.handoffNext).toEqual({id:s.id,state:'succeeded'});
  expect((await (await get('/'+s.id+'/output')).json()).chunks).toMatchObject([{text:'fixture output'}]);
}));


// Run the real browser separately when the cloud's browser executable is explicitly available.
if(process.env.RUNDO_BROWSER_TOOL&&process.env.RUNDO_BROWSER_EXECUTABLE){
  const tool=process.env.RUNDO_BROWSER_TOOL,executablePath=process.env.RUNDO_BROWSER_EXECUTABLE;
  it('Chromium renders the sealed review and can approve a successor without leaving the original task',()=>scenario('handoff-proof',async s=>{
    const runtime=s.runtime(true,true),listener=await listenRuntimeLoopback(runtime);
    const {chromium}=createRequire(join(tool,'proof.cjs'))('playwright-core');
    try{
      const browser=await chromium.launch({executablePath,chromiumSandbox:true,headless:true,
        args:['--no-proxy-server','--disable-background-networking']});
      try{
        const context=await browser.newContext({serviceWorkers:'block'});
        await context.route('**/*',(r:{request():{url():string};continue():Promise<void>;abort():Promise<void>})=>
          new URL(r.request().url()).origin===listener.url?r.continue():r.abort());
        const page=await context.newPage();
        page.setDefaultTimeout(6000);
        await page.goto(listener.url);
        await page.locator('#token').fill('ab'.repeat(32));
        await page.locator('#connect button').click();
        await page.locator('#inbox').getByRole('button',{name:new RegExp(s.sourceId.slice(0,8))}).click();
        await page.getByRole('button',{name:/查看接班任务/}).click();
        await page.getByText(reviewedSummary,{exact:false}).waitFor();
        await page.getByText('产物引用：1 项（不发送文件正文）',{exact:false}).waitFor();
        expect(await page.locator('#handoff-context').textContent()).toContain('只读');
        expect(await page.locator('#prompt-review-text').textContent()).toBe(instruction);
        await expect(lstat(s.log)).rejects.toMatchObject({code:'ENOENT'});
        await page.getByRole('button',{name:'批准执行'}).click();
        await vi.waitFor(()=>expect(s.ledger.get(owner,s.id)?.state).toBe('succeeded'),{timeout:4000});
        await page.locator('#inbox').getByRole('button',{name:new RegExp(s.sourceId.slice(0,8))}).click();
        await page.getByRole('button',{name:/查看接班任务.*已成功/}).waitFor();
      }finally{await browser.close();}
    }finally{await listener.close();}
  }),20000);
}
