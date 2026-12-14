import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {lstat,mkdir,mkdtemp,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {expect,it} from 'vitest';
import {enrollLocalRuntime} from '../../apps/server/src/runtime/local-enrollment.ts';
import {initLocalToken,readLocalToken} from '../../packages/protocol/src/local/token.ts';

const cli=fileURLToPath(new URL('../../apps/cli/src/production-cli.ts',import.meta.url));
const peer=fileURLToPath(new URL('../helpers/acp-v2-session-peer.mjs',import.meta.url));
const base='/v1/runtime/tasks';
const instruction='synthetic approved text',artifactBytes='private body must not travel automatically';
const skip=!['linux','darwin'].includes(process.platform);
type Row={id:string;state:string;manualHandoff?:boolean;handoffPhase?:string;handoffNext?:{id:string;state:string};
  handoffReview?:{artifactCount:number;access:string;automaticProviderReview?:boolean};approval:{id:string;actionDigest:string;state:string}};

type SourceMode='proved-terminal'|'handoff-cancel'|'handoff-background-cancel'|'rate-limit-confirmed'|'rate-limit-unnegotiated'|'rate-limit-warning'|'rate-limit-busy'|'rate-limit-queued'|'rate-limit-queued-busy'|'rate-limit-usage-only'|'rate-limit-generic-provider'|'rate-limit-connection';
async function withConfig(test:(config:Awaited<ReturnType<typeof setup>>)=>Promise<void>,mode:SourceMode='proved-terminal'){
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-manual-handoff-')));
  try{await test(await setup(root,mode));}finally{await rm(root,{recursive:true,force:true});}
}
async function setup(root:string,mode:SourceMode){
  const directory=join(root,'home'),project=join(root,'work'),log=join(root,'successor.log');
  const executable=await realpath(process.execPath),sourceLog=join(root,'source.log');
  await mkdir(project,{mode:0o700});await initLocalToken(directory);
  await writeFile(join(project,'evidence.txt'),artifactBytes,{mode:0o600});
  const token=await readLocalToken(directory);
  const automatic=mode.startsWith('rate-limit-');
  const config={directory,tenant:'fixture',owner:'owner',port:0,artifacts:true,
    agent:{workspace:'project',root:project,executable,args:[peer,mode,'durable-fixture',sourceLog],searchPath:[project],handoffExitProof:true,
      ...(automatic?{codexFailureSignal:'air-v1' as const}:{})},
    handoff:{policy:'same-host-unrestricted' as const,agentId:'alternate',label:'Alternate ACP',executable,
      args:[peer,automatic?'handoff-rate-target':'handoff-proof','durable-fixture',log],
      ...(automatic?{onRateLimit:'review' as const}:{})},
  };
  await writeFile(join(directory,'server.json'),JSON.stringify(config),{mode:0o600});
  return {root,config,log,token,sourceLog};
}
async function withServer(test:(arg:{url:string;log:string;sourceLog:string;token:string;source:Row;send(path:string,body?:object,headers?:Record<string,string>):Promise<Response>;read(id:string):Promise<Row>;approve(row:Row):Promise<Response>;signal:AbortSignal})=>Promise<void>,mode:SourceMode='proved-terminal'){
  await withConfig(async({root,config,token,log,sourceLog})=>{
    const child=spawn(process.execPath,[cli,'up','--web'],{cwd:root,env:{HOME:root,RUNDO_HOME:config.directory,PATH:'',LANG:'C.UTF-8'},
      stdio:['ignore','pipe','pipe']});
    const closed=once(child,'close'),lines=createInterface({input:child.stdout});
    let stderr='';
    child.stderr.on('data',data=>{stderr+=String(data).slice(0,1000);});
    const signal=AbortSignal.timeout(15_000);
    try{
      const [line]=await Promise.race([once(lines,'line',{signal}),closed.then(()=>{throw Error(stderr);})]);
      const {url}=JSON.parse(line) as {url:string};
      expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
      const send=(path:string,body?:object,headers:Record<string,string>={})=>fetch(url+base+path,{signal,redirect:'error',
        method:body?'POST':'GET',headers:{authorization:'Bearer rundo-owner-'+token,'content-type':'application/json',...headers},
        ...(body?{body:JSON.stringify(body)}:{})});
      const read=async(id:string)=>(await (await send('/'+id)).json() as {task:Row}).task;
      const approve=(row:Row)=>send('/'+row.id+'/approval',{approvalId:row.approval.id,actionDigest:row.approval.actionDigest,decision:'approve'});
      const received=await send('',{messageId:crypto.randomUUID(),text:instruction});
      expect(received.status).toBe(201);
      const {task:source}=await received.json() as {task:Row};
      expect((await (await send('/'+source.id+'/handoff-options')).json()).targets).toEqual([]);
      expect((await approve(source)).status).toBe(200);
      for(;;){
        const row=await read(source.id);
        if(mode==='rate-limit-confirmed'?!!row?.handoffNext:
          mode==='rate-limit-busy'||mode.startsWith('rate-limit-queued')?row?.state==='running':
          mode.startsWith('rate-limit-')?row?.state==='failed':
          row?.handoffPhase===(mode==='proved-terminal'?'ready':'stop-required'))break;
        await delay(50,undefined,{signal});
      }
      await test({url,source,token,log,sourceLog,send,read,approve,signal});
    }finally{
      lines.close();child.kill('SIGTERM');await closed;
    }
  },mode);
}

it.skipIf(skip)('opts in one distinct native target without accepting a guessed sandbox label or absent exit proof',()=>withConfig(async({config})=>{
  const setup=await enrollLocalRuntime(config);
  try{
    expect(setup.handoffTarget?.manual?.targets).toEqual([{id:'alternate',label:'Alternate ACP'}]);
    expect(setup.handoffTarget?.manual?.repeatedFailureTarget).toBeUndefined();
    const enabled=await enrollLocalRuntime({...config,handoff:{...config.handoff,onRepeatedFailure:'review'}});
    try{expect(enabled.handoffTarget?.manual?.repeatedFailureTarget).toBe('alternate');}
    finally{enabled.close();}
    await expect(enrollLocalRuntime({...config,handoff:{...config.handoff,onRepeatedFailure:'start'}})).rejects.toMatchObject({code:'CONFIG_FIELDS'});
    const scope={tenant:config.tenant,owner:config.owner,workspace:config.agent.workspace,threadId:'direct'};
    const revision=setup.handoffSource!.configurationRevision;
    expect(setup.handoffTarget?.manual?.source(scope,revision)).toEqual({agentId:'local-acp',access:'unrestricted'});
    expect(setup.handoffTarget?.manual?.source(scope,'0'.repeat(64))).toBeUndefined();
    expect(setup.handoffTarget?.lookupTarget({...scope,owner:'wrong-owner'},'alternate')).toBeUndefined();
    expect(setup.handoffTarget?.lookupTarget(scope,'alternate')?.enforcedAccess).toBe('unrestricted');
    await expect(enrollLocalRuntime({...config,handoff:{...config.handoff,policy:'read-only'}})).rejects.toMatchObject({code:'CONFIG_FIELDS'});
    await expect(enrollLocalRuntime({...config,agent:{...config.agent,handoffExitProof:false}})).rejects.toMatchObject({code:'CONFIG_FIELDS'});
    await expect(enrollLocalRuntime({...config,handoff:{...config.handoff,args:config.agent.args}})).rejects.toMatchObject({code:'CONFIG_FIELDS'});
  }finally{setup.close();}
}));

it.skipIf(skip)('from the actual up --web command previews a source and files, deduplicates submit, and starts only after separate approval',()=>withServer(async({url,source,log,send,read,approve,signal})=>{
  const importFile=await send('/'+source.id+'/artifacts',{relativePath:'evidence.txt'});
  expect(importFile.status).toBe(200);
  const {item}=await importFile.json();
  expect((await (await send('/'+source.id+'/handoff-options')).json())).toEqual({
    targets:[{id:'alternate',label:'Alternate ACP'}],artifacts:[{id:item.id,name:item.name}],
  });
  const prepare='/'+source.id+'/handoff/preview',submit='/'+source.id+'/handoff/submit';
  const input={targetAgentId:'alternate',nextInstruction:instruction,artifactIds:[item.id]};
  expect((await send(prepare,{...input,artifactIds:[crypto.randomUUID()]})).status).toBe(409);
  expect((await send(prepare,input,{origin:'https://cross.example'})).status).toBe(403);
  expect((await send(prepare,{...input,executable:'/arbitrary/path'})).status).toBe(400);
  const {review}=await (await send(prepare,input)).json();
  expect(review).toMatchObject({access:'unrestricted',target:'Alternate ACP',instruction,summary:'fixture output',artifacts:[item.name]});
  expect(JSON.stringify(review)).not.toContain(artifactBytes);
  expect((await read(source.id)).handoffNext).toBeUndefined();
  expect((await send(submit,{id:review.id,digest:'1'.repeat(64)})).status).toBe(409);
  const receipts=await Promise.all([send(submit,{id:review.id,digest:review.digest}),send(submit,{id:review.id,digest:review.digest})]);
  expect(receipts.map(r=>r.status)).toEqual([201,201]);
  const [first,second]=await Promise.all(receipts.map(r=>r.json() as Promise<{taskId:string}>));
  expect(first).toEqual(second);
  const row=await read(first!.taskId);
  const headers={origin:new URL(url).origin,'sec-fetch-site':'same-origin'};
  const queue=await (await send('/activity?lane=attention',undefined,headers)).json();
  expect(queue.items).toMatchObject([{id:row.id,handoff:true,attention:'task'}]);
  const overview=await (await send('/'+source.id+'/overview',undefined,headers)).json();
  expect(overview.task).toMatchObject({successor:row.id,files:[{name:item.name}]});
  expect(JSON.stringify([queue,overview])).not.toContain(artifactBytes);
  expect(row).toMatchObject({state:'queued',approval:{state:'pending'},handoffReview:{artifactCount:1,access:'unrestricted'}});
  await expect(lstat(log)).rejects.toMatchObject({code:'ENOENT'});
  expect((await approve(row)).status).toBe(200);
  for(;;){
    if((await read(row.id)).state==='succeeded')break;
    await delay(50,undefined,{signal});
  }
  expect((await read(source.id)).handoffNext).toEqual({id:row.id,state:'succeeded'});
  const body=await readFile(log,'utf8'),events=body.trim().split('\n').map(line=>JSON.parse(line));
  expect(events.map(event=>event.event)).toEqual(['spawn','prompt']);
  expect(JSON.parse(events[1].prompt[1].text.split('\n')[1]).artifacts).toEqual([{id:item.id,sha256:item.sha256}]);
  expect(body).not.toContain(artifactBytes);
}),20000);

it.skipIf(skip)('only an explicit stop and independently proven exit let a live source enter review',()=>withServer(async({source,sourceLog,log,send,read,approve,signal})=>{
  const prefix='/'+source.id;
  const input={targetAgentId:'alternate',nextInstruction:instruction};
  expect(await (await send(prefix+'/handoff-options')).json()).toMatchObject({phase:'stop-required',targets:[]});
  expect((await send(prefix+'/handoff/preview',input)).status).toBe(409);
  expect((await send(prefix+'/handoff/stop',{externalId:'untrusted'})).status).toBe(400);
  expect((await send(prefix+'/handoff/stop',{},{origin:'https://cross.example'})).status).toBe(403);
  expect((await send(prefix+'/handoff/stop',{},{authorization:'Bearer wrong'})).status).toBe(401);
  const {item}=await (await send(prefix+'/followups',{requestId:crypto.randomUUID(),text:'Do not replay this queued follow-up',mode:'queue'})).json();
  expect(item.state).toBe('pending');
  expect((await read(source.id)).state).toBe('running');
  expect(await readFile(sourceLog,'utf8')).not.toContain('"event":"cancel"');
  expect((await send(prefix+'/handoff/stop',{})).status).toBe(202);
  expect((await send(prefix+'/handoff/stop',{})).status).toBe(409);
  while((await read(source.id)).handoffPhase!=='ready')await delay(40,undefined,{signal});
  expect((await read(source.id)).state).toBe('cancelled');
  expect((await readFile(sourceLog,'utf8')).match(/"event":"cancel"/g)).toHaveLength(1);
  const {review}=await (await send(prefix+'/handoff/preview',input)).json();
  expect(review.summary).toBe('fixture output');
  const {taskId}=await (await send(prefix+'/handoff/submit',{id:review.id,digest:review.digest})).json();
  const pending=await read(taskId);
  expect(pending.approval.state).toBe('pending');
  await expect(lstat(log)).rejects.toMatchObject({code:'ENOENT'});
  expect((await approve(pending)).status).toBe(200);
  while((await read(taskId)).state!=='succeeded')await delay(40,undefined,{signal});
  const body=await readFile(log,'utf8');
  expect(body.match(/"event":"spawn"/g)).toHaveLength(1);
  expect(body).not.toContain('Do not replay this queued follow-up');
}, 'handoff-cancel'),20000);

it.skipIf(skip)('foreground cancel with remaining background work cannot produce a handoff preview',()=>withServer(async({source,sourceLog,log,send,read,signal})=>{
  const prefix='/'+source.id;
  expect((await send(prefix+'/handoff/stop',{})).status).toBe(202);
  while(!(await readFile(sourceLog,'utf8')).includes('"event":"cancel"'))await delay(40,undefined,{signal});
  await delay(450,undefined,{signal});
  expect((await read(source.id)).handoffPhase).toBe('waiting');
  expect((await send(prefix+'/handoff/preview',{targetAgentId:'alternate',nextInstruction:instruction})).status).toBe(409);
  expect((await read(source.id)).handoffNext).toBeUndefined();
  await expect(lstat(log)).rejects.toMatchObject({code:'ENOENT'});
}, 'handoff-background-cancel'),20000);

it.skipIf(skip)('automatically creates just one review for a negotiated rate limit and starts nothing before explicit approval',()=>withServer(async({source,log,send,read,approve,signal})=>{
  const parent=await read(source.id),pending=await read(parent.handoffNext!.id);
  expect(parent.state).toBe('failed');
  expect(pending).toMatchObject({state:'queued',approval:{state:'pending'},
    handoffReview:{automaticProviderReview:true,artifactCount:0,summary:'fixture output'}});
  expect(JSON.stringify(pending)).not.toContain('Synthetic private vendor diagnostic');
  await expect(lstat(log)).rejects.toMatchObject({code:'ENOENT'});
  const extra=await send('',{messageId:crypto.randomUUID(),text:instruction});
  const {task:next}=await extra.json() as {task:Row};
  expect((await approve(next)).status).toBe(200);
  await delay(600,undefined,{signal});
  expect((await read(next.id)).state).toBe('queued'); // Primary is in cooldown.
  expect((await read(source.id)).handoffNext?.id).toBe(pending.id);
  expect((await approve(pending)).status).toBe(200);
  while((await read(pending.id)).state!=='succeeded')await delay(50,undefined,{signal});
  const launch=await readFile(log,'utf8');
  expect(launch.match(/"event":"spawn"/g)).toHaveLength(1);
  expect(launch).not.toContain(instruction); // The source prompt is not replayed.
},'rate-limit-confirmed'),20000);

it.skipIf(skip).each(['rate-limit-queued','rate-limit-queued-busy'] as const)
  ('retains the original fault without inserting a claimed queue item (%s)',mode=>withServer(async({source,sourceLog,log,send,read,approve,signal})=>{
    const prefix='/'+source.id+'/followups',text='Private queued input must not be replayed';
    const request=await send(prefix,{requestId:crypto.randomUUID(),text,mode:'queue'});
    expect(request.status).toBe(201);
    const {item}=await request.json();
    expect((await send(prefix+'/'+item.id+'/approval',{digest:item.digest,decision:'approve'})).status).toBe(200);
    const followups=async()=>(await (await send(prefix)).json()).items as {state:string}[];
    while((await followups())[0]?.state!=='claimed')await delay(30,undefined,{signal});
    expect((await read(source.id)).handoffNext).toBeUndefined();
    await writeFile(sourceLog+'.release','fixture only',{flag:'wx'});
    const busy=mode==='rate-limit-queued-busy';
    let parent=await read(source.id);
    while(busy?parent.state!=='running'||(await followups())[0]?.state!=='uncertain':!parent.handoffNext){
      await delay(50,undefined,{signal});
      parent=await read(source.id);
    }
    expect(await followups()).toEqual([expect.objectContaining({id:item.id,state:'uncertain',text})]);
    await expect(lstat(sourceLog)).rejects.toMatchObject({code:'ENOENT'});
    await expect(lstat(log)).rejects.toMatchObject({code:'ENOENT'});
    if(busy){
      expect(parent.handoffNext).toBeUndefined(); // Idle/error with a live background terminal is not retirement.
      return;
    }
    expect(parent.state).toBe('failed');
    const successor=await read(parent.handoffNext!.id);
    expect(successor).toMatchObject({state:'queued',approval:{state:'pending'},handoffReview:{automaticProviderReview:true}});
    await delay(400,undefined,{signal});
    expect((await read(source.id)).handoffNext?.id).toBe(successor.id);
    await expect(lstat(log)).rejects.toMatchObject({code:'ENOENT'});
    expect((await approve(successor)).status).toBe(200);
    while((await read(successor.id)).state!=='succeeded')await delay(50,undefined,{signal});
    const launches=await readFile(log,'utf8');
    expect(launches.match(/"event":"spawn"/g)).toHaveLength(1);
    expect(launches).not.toContain(text);
  },mode),20000);

it.skipIf(skip).each(['rate-limit-unnegotiated','rate-limit-warning','rate-limit-busy'] as const)
  ('does not queue a successor without an attributable, retired rate-limit failure (%s)',mode=>withServer(async({source,log,read,signal})=>{
    await delay(600,undefined,{signal});
    expect((await read(source.id)).handoffNext).toBeUndefined();
    await expect(lstat(log)).rejects.toMatchObject({code:'ENOENT'});
  },mode),20000);

it.skipIf(skip).each(['rate-limit-usage-only','rate-limit-generic-provider','rate-limit-connection'] as const)
  ('does not declare billing, block new approvals or transfer the old one on an ambiguous ACP failure (%s)',mode=>
    withServer(async({source,read,send,approve,signal,log})=>{
      const next=await send('',{messageId:crypto.randomUUID(),text:instruction});
      const {task}=await next.json() as {task:Row};
      expect((await read(task.id)).approval.state).toBe('pending');
      expect((await approve(task)).status).toBe(200);
      while((await read(task.id)).state!=='failed')await delay(50,undefined,{signal}); // No inferred offline/cooldown.
      for(const id of [source.id,task.id]){
        const row=await read(id);
        expect(row.state).toBe('failed');expect(row.handoffNext).toBeUndefined();
        expect(JSON.stringify(row)).not.toMatch(/payment required|insufficient_quota|欠费|未付款|续费|本机 Agent 要求登录|synthetic private/i);
      }
      await expect(lstat(log)).rejects.toMatchObject({code:'ENOENT'});
    },mode),20000);

if(!skip&&process.env.RUNDO_BROWSER_TOOL&&process.env.RUNDO_BROWSER_EXECUTABLE){
  const tool=process.env.RUNDO_BROWSER_TOOL,executablePath=process.env.RUNDO_BROWSER_EXECUTABLE;
  const browserScenarios=[
    ['/','handoff-cancel'],['/chat','handoff-cancel'],['/','rate-limit-confirmed'],['/chat','rate-limit-confirmed'],
  ] as const;
  it.each(browserScenarios)('Chromium reviews and approves a source in %s (%s)',(path,mode)=>withServer(async({url,source,token,log,read,signal})=>{
    const {chromium}=createRequire(join(tool,'proof.cjs'))('playwright-core');
    const browser=await chromium.launch({executablePath,headless:true,chromiumSandbox:true,args:['--no-proxy-server','--disable-background-networking']});
    try{
      const context=await browser.newContext({serviceWorkers:'block'});
      await context.route('**/*',(route:{request():{url():string};continue():Promise<void>;abort():Promise<void>})=>
        new URL(route.request().url()).origin===url?route.continue():route.abort());
      const page=await context.newPage();page.setDefaultTimeout(6000);
      const prefix=path==='/chat'?'chat-':'';
      await page.goto(url+path);await page.locator('#'+prefix+'token').fill(token);await page.locator('#'+prefix+'connect button').click();
      if(path==='/chat'){
        await page.locator('#chat-message').waitFor();
        await page.locator('#chat-activity').click();
      }
      const list=page.locator(path==='/chat'?'#chat-activity-rows':'#inbox');
      await list.getByRole('button',{name:new RegExp(source.id.slice(0,8))}).click();
      if(path==='/chat')await page.getByRole('button',{name:'展开完整任务'}).click();
      if(mode==='rate-limit-confirmed'){
        await page.getByRole('button',{name:/查看接班任务/}).click();
        await page.getByText('原 Agent 确认限流。Rundo 已准备接班，尚未启动。',{exact:false}).waitFor();
      }else{
        await page.getByRole('button',{name:'发起 Agent 接班'}).click();
        const dialog=page.getByRole('dialog',{name:'发起 Agent 接班'});
        await dialog.getByRole('button',{name:'确认停止原 Agent'}).waitFor();
        await dialog.getByRole('button',{name:'关闭'}).click();
        expect((await read(source.id)).state).toBe('running');
        await page.getByRole('button',{name:'发起 Agent 接班'}).click();
        await dialog.getByRole('button',{name:'确认停止原 Agent'}).click();
        await dialog.getByRole('textbox',{name:'给新 Agent 的指令'}).fill(instruction);
        await dialog.getByRole('button',{name:'预览接班'}).click();
        await dialog.getByText('接班 Agent：Alternate ACP · 与原 Agent 相同的主机访问，不是沙盒',{exact:true}).waitFor();
        await dialog.getByRole('button',{name:'创建待审批接班任务'}).click();
      }
      await page.getByRole('button',{name:'批准执行'}).waitFor({state:'visible'});
      await expect(lstat(log)).rejects.toMatchObject({code:'ENOENT'});
      await page.getByRole('button',{name:'批准执行'}).click();
      for(;;){
        if((await read(source.id)).handoffNext?.state==='succeeded')break;
        await delay(50,undefined,{signal});
      }
    }finally{await browser.close();}
  },mode),25000);
}
