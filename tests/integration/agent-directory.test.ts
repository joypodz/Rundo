import {it,expect,vi} from 'vitest';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {listenRuntimeLoopback} from '../../apps/server/src/runtime/loopback.ts';
import {randomUUID} from 'node:crypto';
import {appendFile} from 'node:fs/promises';
import {directoryLab,origin,routes} from '../helpers/runtime-proof/directory.ts';
import {enrollLocalRuntime} from '../../apps/server/src/runtime/local-enrollment.ts';
import type {AgentChoice} from '../../packages/protocol/src/agent-choice.ts';

type Host=Awaited<ReturnType<Awaited<ReturnType<typeof directoryLab>>['start']>>;
const request=(choice?:AgentChoice)=>({messageId:randomUUID(),text:'synthetic',...(choice?{agentChoice:choice}:{})});
async function pick(s:Host){
  const settings=(await s.get('/features')).operatorSettings.agentDirectory;
  expect(settings.primary).toBe('First ACP');
  expect(settings.items).toEqual([{id:'other',label:'第二个执行器',revision:expect.stringMatching(/^[0-9a-f]{64}$/),available:true}]);
  const {id,revision}=settings.items[0];
  return {id,revision} as AgentChoice;
}
async function complete(s:Host,id:string){
  expect((await s.approve(id)).ok).toBe(true);
  await vi.waitFor(async()=>{
    await s.runtime.pump();
    expect((await s.get('/'+id)).task.state).toBe('succeeded');
  },{timeout:6000});
}
it('routes a named registration and the next default independently, with no probe or prompt before explicit approval',async()=>{
  const lab=await directoryLab(),s=await lab.start();
  try{
    const choice=await pick(s);
    expect(JSON.stringify(await s.get('/features'))).not.toContain(lab.dir);
    expect((await s.get('/features')).operatorSettings.agentDirectory.items[0]).not.toHaveProperty('args');
    const first=request(choice);
    const created=await s.call('',first);
    expect(created.status).toBe(201);
    const id=(await created.json()).task.id;
    expect((await s.call('',first)).status).toBe(200);
    expect((await s.call('',{messageId:first.messageId,text:'synthetic'})).status).toBe(409);
    const detail=await s.get('/'+id);
    expect(detail.task.agentTarget).toEqual({...choice,label:'第二个执行器'});
    expect(detail.task.promptReview.text).toBe('synthetic');
    expect(detail.task.approval.state).toBe('pending');
    await s.runtime.pump();
    expect([await lab.primary(),await lab.other()]).toEqual([[],[]]);
    await complete(s,id);
    expect((await lab.other()).filter(f=>f.method==='session/prompt')).toMatchObject([{key:id+':start'}]);
    expect(await lab.primary()).toEqual([]);
    const next=(await (await s.call('',request())).json()).task;
    expect((await s.get('/'+next.id)).task).not.toHaveProperty('agentTarget');
    await complete(s,next.id);
    expect((await lab.primary()).filter(f=>f.method==='session/prompt')).toMatchObject([{key:next.id+':start'}]);
    expect((await lab.other()).filter(f=>f.method==='session/prompt')).toHaveLength(1);
    expect(lab.db.prepare('SELECT spent FROM runtime_local_prompts').all()).toEqual([{spent:1},{spent:1}]);
  }finally{await s.close();await lab.close();}
},15000);
it('ties option tickets to their issuing agent, never combines another model or owner, and seals one model admission',async()=>{
  const lab=await directoryLab(),s=await lab.start();
  try{
    const choice=await pick(s),catalog=await (await s.call('/acp-options',{agentChoice:choice})).json();
    expect(catalog.agentLabel).toBe('第二个执行器');
    const acpChoice={catalogId:catalog.catalogId,model:{configId:'engine',value:'fixture/b'}};
    expect((await s.call('',{...request(),acpChoice})).status).toBe(409);
    expect((await s.call('',{...request(choice),mode:'orchestrate'})).status).toBe(409);
    expect((await s.call('',{...request(choice),agentChoice:{...choice,executable:process.execPath}})).status).toBe(400);
    expect((await s.call('',request({...choice,revision:'a'.repeat(64)}))).status).toBe(409);
    expect((await s.call('',request(choice),{origin:'https://other.invalid'})).status).toBe(403);
    expect((await s.call('',request(choice),{authorization:'Bearer rundo-owner-'+'0'.repeat(64)})).status).toBe(401);
    const task=(await (await s.call('',{...request(choice),acpChoice})).json()).task;
    expect((await s.get('/'+task.id)).task.acpSelection.configurationRevision).toBe(choice.revision);
    expect((await s.call('',{...request(choice),acpChoice})).status).toBe(409);
    await complete(s,task.id);
    expect((await lab.other()).filter(f=>f.method==='session/prompt')).toMatchObject([{model:'fixture/b',key:task.id+':start'}]);
    expect(await lab.primary()).toEqual([]);
    expect(lab.db.prepare('SELECT spent FROM runtime_local_prompts').get()).toEqual({spent:1});
    expect(lab.db.prepare('SELECT count(*) AS count FROM runtime_acp_prompt_permits').get()).toEqual({count:1});
  }finally{await s.close();await lab.close();}
},12000);
it('does not switch to a default after an adapter edit, reenrollment or removal, even across restart',async()=>{
  const lab=await directoryLab();
  let s=await lab.start();
  try{
    const choice=await pick(s);
    const create=async()=>(await (await s.call('',request(choice))).json()).task.id;
    const approved=await create(),waiting=await create();
    expect((await s.approve(approved)).ok).toBe(true);
    await appendFile(lab.alternate,'\n// changed physical entry\n');
    await s.runtime.pump();
    expect((await s.get('/'+waiting)).task.registrationUnavailable).toBe(true);
    expect((await s.approve(waiting)).status).toBe(409);
    expect((await s.call('',request(choice))).status).toBe(409);
    await s.close();s=await lab.start();
    expect((await pick(s)).revision).not.toBe(choice.revision);
    expect((await s.approve(waiting)).status).toBe(409);
    await s.runtime.pump();await s.close();
    s=await lab.start({...lab.config,additionalAgents:undefined});
    await s.runtime.pump();
    expect((await s.get('/'+approved)).task).toMatchObject({registrationUnavailable:true,state:'queued',agentTarget:choice});
    expect((await s.get('/'+waiting)).task.registrationUnavailable).toBe(true);
    expect([await lab.primary(),await lab.other()]).toEqual([[],[]]);
  }finally{await s.close();await lab.close();}
});
it('invalidates approvals when a single primary Node adapter changes in place',async()=>{
  const lab=await directoryLab();
  const config={...lab.config,additionalAgents:undefined,agent:{...lab.config.agent,
    args:[lab.alternate,...lab.config.agent.args.slice(1)]}};
  let s=await lab.start(config);
  try{
    const create=async()=>(await (await s.call('',request())).json()).task.id;
    const pending=await create(),approved=await create();
    expect((await s.approve(approved)).ok).toBe(true);
    const revision=s.host.selectedEnrollment.configurationRevision;
    await appendFile(lab.alternate,'\n// changed\n');
    await s.runtime.pump();
    expect((await s.approve(pending)).status).toBe(409);
    await s.close();
    s=await lab.start(config);
    expect(s.host.selectedEnrollment.configurationRevision).not.toBe(revision);
    await s.runtime.pump();
    expect((await s.get('/'+approved)).task).toMatchObject({registrationUnavailable:true,state:'queued'});
    expect(await lab.primary()).toEqual([]);
    await complete(s,await create());
    expect((await lab.primary()).filter(frame=>frame.method==='session/prompt')).toHaveLength(1);
  }finally{await s.close();await lab.close();}
});
it('expires a selected approval during a pause without asking the target to start',async()=>{
  let now=Date.now();
  const lab=await directoryLab(),s=await lab.start(lab.config,()=>now);
  try{
    const choice=await pick(s),catalog=await (await s.call('/acp-options',{agentChoice:choice})).json();
    const acpChoice={catalogId:catalog.catalogId,model:{configId:'engine',value:'fixture/b'}};
    const {task}=await (await s.call('',{...request(choice),acpChoice})).json();
    const before=await lab.other();
    expect((await s.runtime.app.request(origin+routes+'/operator-controls',{headers:s.headers,method:'PUT',
      body:JSON.stringify({revision:0,pauseStarts:true,pausedChannels:[]})})).status).toBe(200);
    expect((await s.approve(task.id)).ok).toBe(true);
    now+=899_999;
    await s.runtime.pump();
    expect((await s.get('/'+task.id)).task.state).toBe('queued');
    ++now;
    await s.runtime.pump();
    expect((await s.get('/'+task.id)).task).toMatchObject({state:'cancelled',approval:{state:'expired'}});
    expect(await lab.other()).toEqual(before);
    expect(await lab.primary()).toEqual([]);
  }finally{await s.close();await lab.close();}
});
it('requires a trusted SQLite registry with distinct ids and labels and compatible workspace policy',async()=>{
  const lab=await directoryLab();
  try{
    const config=lab.config,entry=config.additionalAgents[0];
    await expect(enrollLocalRuntime(config)).rejects.toMatchObject({code:'CONFIG_FIELDS'});
    for(const change of [{additionalAgents:[entry,entry]},{additionalAgents:[{...entry,id:'default'}]},
      {additionalAgents:[{...entry,label:config.agent.label}]},{agent:{...config.agent,gitRollback:'exclusive-worktree'}}])
      await expect(enrollLocalRuntime({...config,...change},'sqlite')).rejects.toMatchObject({code:'CONFIG_FIELDS'});
  }finally{await lab.close();}
});

const tool=process.env.RUNDO_BROWSER_TOOL,executablePath=process.env.RUNDO_BROWSER_EXECUTABLE;
if(tool&&executablePath)it('Chromium: choose a profile, discover its own models, review on both surfaces, approve and retain the selected profile',async()=>{
  const lab=await directoryLab(),s=await lab.start();
  const listener=await listenRuntimeLoopback(s.runtime);
  const {chromium}=createRequire(join(tool,'proof.cjs'))('playwright-core');
  const browser=await chromium.launch({executablePath,chromiumSandbox:true,headless:true,args:['--disable-background-networking','--no-proxy-server']});
  try{
    const context=await browser.newContext({viewport:{width:1280,height:800},locale:'zh-CN',serviceWorkers:'block'});
    const faults:string[]=[];
    const page=await context.newPage();
    page.setDefaultTimeout(7000);
    page.on('pageerror',(err:Error)=>faults.push(err.message));
    const l=(s:string)=>page.locator(s);
    const capture=async(label:string)=>{
      if(process.env.RUNDO_BROWSER_PROOFS)
        await page.screenshot({path:join(process.env.RUNDO_BROWSER_PROOFS,label+'.png')});
    };
    await page.goto(listener.url+'/chat#rundo-dev='+s.devBrowser.issue());
    await l('#chat-message').waitFor();
    expect([await lab.primary(),await lab.other()]).toEqual([[],[]]);
    await l('#chat-executor').click();await l('#chat-choose-model').click();
    await page.getByRole('button',{name:'第二个执行器'}).click();
    await l('#chat-acp-models button').last().waitFor();
    await capture('agents');
    await l('#chat-acp-models button').last().click();
    await l('#chat-message').fill('synthetic');
    await l('#chat-send').click();
    await l('#chat-thread').getByText(/指定 Agent · 第二个执行器/).waitFor();
    await l('#chat-thread').getByText(/engine = fixture\/b/).waitFor();
    await capture('named-approval');
    expect(await l('#chat-executor-name').textContent()).toContain('第二个执行器');
    const other=await context.newPage();
    other.setDefaultTimeout(6000);await other.goto(listener.url);
    await other.locator('#token').fill(s.host.ownerToken);await other.locator('#connect button').click();
    await other.locator('#inbox button').first().click();
    await other.locator('#agent-target-review').getByText(/第二个执行器/).waitFor();
    await other.close();
    expect((await lab.other()).filter(f=>f.method==='session/prompt')).toHaveLength(0);
    await page.getByRole('button',{name:'批准执行'}).click();
    await page.getByText('fixture selection accepted',{exact:true}).waitFor();
    expect((await lab.primary()).filter(f=>f.method==='session/prompt')).toHaveLength(0);
    expect((await lab.other()).filter(f=>f.method==='session/prompt')).toMatchObject([{model:'fixture/b'}]);
    expect(faults).toEqual([]);
  }finally{await browser.close();await listener.close();await s.close();await lab.close();}
},25000);

it('a different workspace on the same database cannot recover, inspect or operate an earlier Web submission',async()=>{
  const lab=await directoryLab();
  let s=await lab.start();
  try{
    const data=request();
    const {task}=await (await s.call('',data)).json();
    const receipt='/submission-receipt?messageId='+data.messageId;
    expect((await s.call(receipt)).status).toBe(200);
    await s.close();
    s=await lab.start({...lab.config,agent:{...lab.config.agent,workspace:'next'}});
    expect((await s.get('')).items).toEqual([]);
    expect((await s.get('/activity?lane=attention')).items).toEqual([]);
    expect(s.runtime.desktopActivity?.()).toEqual([]);
    for(const path of [receipt,'/'+task.id,'/'+task.id+'/followups','/'+task.id+'/output']){
      expect((await s.call(path)).status).toBe(404);
    }
    expect((await s.call('/'+task.id+'/approval',{approvalId:task.approval.id,actionDigest:task.approval.actionDigest,decision:'approve'})).status).toBe(404);
    expect((await s.call('',data)).status).toBe(409);
    expect(await s.runtime.pump()).toBe(0);
    expect([await lab.primary(),await lab.other()]).toEqual([[],[]]);
    await s.close();
    s=await lab.start();
    expect((await s.get(receipt)).taskId).toBe(task.id);
    expect((await s.get('/'+task.id)).task.approval.state).toBe('pending');
  }finally{await s.close();await lab.close();}
});
