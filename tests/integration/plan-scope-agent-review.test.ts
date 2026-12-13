import {randomUUID} from 'node:crypto';
import {mkdtemp,mkdir,realpath,writeFile,rm,chmod} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {DatabaseSync} from 'node:sqlite';
import {expect,it,vi} from 'vitest';
import {initLocalToken} from '../../packages/protocol/src/local/token.ts';
import {enrollLocalRuntime} from '../../apps/server/src/runtime/local-enrollment.ts';
import {createRuntimeApp} from '../../apps/server/src/runtime/app.ts';
import {listenRuntimeLoopback} from '../../apps/server/src/runtime/loopback.ts';

const base='/v1/runtime/tasks';
const peer=fileURLToPath(new URL('../helpers/acp-plan-scope-peer.mjs',import.meta.url));
const browserTool=process.env.RUNDO_BROWSER_TOOL,executablePath=process.env.RUNDO_BROWSER_EXECUTABLE;
type Route={request():{url():string;method():string;headers():Record<string,string>;postData():string|null};abort():Promise<void>;
  fulfill(o:{status:number;headers:Record<string,string>;body:string}):Promise<void>};

it.skipIf(!['darwin','linux'].includes(process.platform))('only shows a private inert review after three separately approved stdio executions exit',async()=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-scope-review-'))),directory=join(root,'home'),project=join(root,'work');
  const release=join(root,'finish-root'),target=join(root,'alternate'),owner={tenant:'synthetic',actor:'owner'};
  const db=new DatabaseSync(':memory:');let app:ReturnType<typeof createRuntimeApp>|undefined,close:undefined|(()=>void);
  let server:Awaited<ReturnType<typeof listenRuntimeLoopback>>|undefined;
  try{
    await mkdir(project);await initLocalToken(directory);
    // A physically enrolled but never executed alternate. Mutating *this exact file* later must remove the hint.
    await writeFile(target,'#!/bin/sh\nexit 1\n',{mode:0o700});
    const reg=await enrollLocalRuntime({directory,...{tenant:owner.tenant,owner:owner.actor},port:0,orchestration:true,
      agent:{workspace:'project',root:project,executable:await realpath(process.execPath),args:[peer,release],handoffExitProof:true},
      handoff:{policy:'same-host-unrestricted',agentId:'alternate',executable:target,args:[]}},'sqlite');close=reg.close;
    const runtime=app=createRuntimeApp({db,driverId:'local-acp',owner,ownerToken:reg.ownerToken,orchestration:{workspace:reg.workspace},
      handoffSource:reg.handoffSource,handoffTarget:reg.handoffTarget,localExecutionAvailable:reg.localExecutionAvailable,
      hooks:{selectedEnrollment:reg.selectedEnrollment,bind:reg.bind,onText(){},reconcileResult:reg.reconcileResult}});
    // Real MCP transport. The test steps the worker explicitly between reviews.
    server=await listenRuntimeLoopback({...runtime,pump:async()=>0});
    const origin=server.url;
    const req=(path:string,method='GET',body?:object,headers:Record<string,string>={},host=origin)=>runtime.app.request(host+base+path,{
      method,headers:{authorization:'Bearer rundo-owner-'+reg.ownerToken,origin,'content-type':'application/json',...headers},
      ...(body?{body:JSON.stringify(body)}:{})});
    const read=async(path:string)=>(await req(path)).json();
    const id=(await(await req('','POST',{messageId:randomUUID(),text:'scope-root',mode:'orchestrate'})).json()).task.id as string;
    const p='/'+id+'/plan',draft=(await(await req(p,'PUT',{revision:0,steps:['step-one','step-two'].map(text=>({id:randomUUID(),enabled:true,text}))})).json()).plan;
    const exact={revision:draft.revision,digest:draft.digest};
    expect((await req(p+'/confirm','POST',exact)).status).toBe(200);
    const approve=async(id:string)=>{
      const {approval}=((await read('/'+id)).task);
      expect((await req('/'+id+'/approval','POST',{approvalId:approval.id,actionDigest:approval.actionDigest,decision:'approve'})).status).toBe(200);
    };
    await approve(id);await runtime.pump();expect((await read('/'+id)).task.state).toBe('running');
    expect((await req(p+'/scope-review','POST',{...exact,assessment:'scope-increased',action:'record-for-review-only'})).status).toBe(200);
    const hint=async()=>(await read(p)).plan?.reviewAgentSwitch;
    expect(await hint()).toBeUndefined();
    const children=db.prepare('SELECT task_id FROM runtime_session_nodes WHERE parent_id=? ORDER BY task_id').all(id).map(r=>String(r.task_id));
    expect(children).toHaveLength(2);
    for(const child of children){
      expect((await read('/'+child)).task.approval.state).toBe('pending');await approve(child);
      await vi.waitFor(async()=>{await runtime.pump();expect((await read('/'+child)).task.state).toBe('succeeded');},{timeout:8000});
    }
    expect(await hint()).toBeUndefined();await writeFile(release,'done');
    await vi.waitFor(async()=>{await runtime.pump();expect(await hint()).toBe(true);},{timeout:8000});
    const totals=()=>db.prepare(`SELECT (SELECT COUNT(*) FROM runtime_tasks) AS tasks,
      (SELECT COUNT(*) FROM runtime_approvals) AS approvals,(SELECT COUNT(*) FROM runtime_handoffs) AS handoffs,
      (SELECT COUNT(*) FROM runtime_acp_retirements) AS exits,total_changes() AS writes`).get();
    const baseline=totals();expect(baseline).toMatchObject({tasks:3,approvals:3,handoffs:0,exits:3});
    for(const res of [await req(p),await req(p)]){
      expect(res.headers.get('cache-control')).toBe('no-store');const body=await res.json();
      expect(body.plan.reviewAgentSwitch).toBe(true);expect(JSON.stringify(body)).not.toContain(reg.handoffSource!.configurationRevision);
      expect(JSON.stringify(body)).not.toContain('fixture output');
    }
    expect((await req(p,'GET',undefined,{authorization:'wrong'})).status).toBe(401);
    for(const response of [await req(p,'GET',undefined,{origin:'https://foreign.example'}),await req(p,'GET',undefined,{'sec-fetch-site':'same-site'}),
      await req(p,'GET',undefined,{origin:'https://public.example'},'https://public.example')]){
      expect((await response.json()).plan.reviewAgentSwitch).toBeUndefined();
    }
    expect(totals()).toEqual(baseline);
    // Each deliberately inconsistent or partial fixture is rolled back before the next assertion.
    const child=children[0]!,other=children[1]!;
    const cases:Array<[string,...string[]]>=[
      ['DELETE FROM runtime_plan_scope_reviews WHERE task_id=?',id],
      ['UPDATE runtime_plan_scope_reviews SET revision=revision+1 WHERE task_id=?',id],
      ['UPDATE runtime_tasks SET state=\'succeeded\' WHERE id=?',id],
      ['DELETE FROM runtime_final_receipts WHERE task_id=?',child],
      ['UPDATE runtime_final_receipts SET status=\'{"state":"running"}\' WHERE task_id=?',child],
      ['DELETE FROM runtime_acp_retirements WHERE task_id=?',child],
      ['UPDATE runtime_acp_retirement_configs SET revision=? WHERE task_id=?','00'.repeat(32),child],
      ['UPDATE runtime_acp_retirements SET session_id=(SELECT session_id FROM runtime_acp_retirements WHERE task_id=?) WHERE task_id=?',other,child],
      ['UPDATE runtime_tasks SET message_id=? WHERE id=?',randomUUID(),child],
      ['UPDATE runtime_tasks SET thread=\'direct\' WHERE id=?',child],
      ['UPDATE runtime_tasks SET actor=\'different\' WHERE id=?',child],
      ['UPDATE runtime_tasks SET driver_id=\'different\' WHERE id=?',child],
      ['UPDATE runtime_approvals SET action_digest=? WHERE task_id=?','11'.repeat(32),child],
      ['UPDATE runtime_approvals SET state=\'pending\' WHERE task_id=?',child],
      ['UPDATE runtime_session_nodes SET workspace=\'elsewhere\' WHERE task_id=?',child],
      ['UPDATE runtime_timeline SET at=at-900001 WHERE task_id=? AND kind=\'task\' AND state=\'succeeded\'',child],
      ['INSERT INTO runtime_acp_rate_limits VALUES(?,1)',child],
      ["INSERT INTO runtime_followups (id,task_id,run_id,request_id,mode,text,digest,expires_at,state) VALUES('f',?,'r','q','queue','private','d',1,'uncertain')",child],
      ["INSERT INTO runtime_acp_retry_links VALUES(?,?,'r','q','a','d',?)",child,other,reg.handoffSource!.configurationRevision],
      ["INSERT INTO runtime_handoffs(source_id,source_attempt,plan_digest,fence,target_driver) VALUES(?,'old','digest','fence','agent')",id],
    ];
    for(const [sql,...args] of cases){
      db.exec('SAVEPOINT probe');try{db.prepare(sql).run(...args);expect(await hint(),sql).toBeUndefined();}
      finally{db.exec('ROLLBACK TO probe; RELEASE probe');}
    }
    // A genuinely long task can still qualify if its final and its children's finals were recent.
    db.exec('SAVEPOINT long_task');db.prepare("UPDATE runtime_timeline SET at=at-1800000 WHERE kind='task' AND state='running'").run();
    expect(await hint()).toBe(true);db.exec('ROLLBACK TO long_task; RELEASE long_task');
    // A queued different task in the same workspace must not be mistaken for useful evidence.
    const queued=await req('','POST',{messageId:randomUUID(),text:'unrelated'});const adjacent=(await queued.json()).task;
    expect(await hint()).toBeUndefined();await req('/'+adjacent.id+'/cancel','POST',{});
    expect(await hint()).toBe(true);
    if(browserTool&&executablePath){
      const {chromium}=createRequire(join(browserTool,'fixture.cjs'))('playwright-core');
      const browser=await chromium.launch({executablePath,chromiumSandbox:true,headless:true,args:['--no-proxy-server','--disable-background-networking']});
      try{
        const context=await browser.newContext({serviceWorkers:'block'}),page=await context.newPage();let posts=0;
        await context.route('**/*',async(route:Route)=>{
          const r=route.request();if(new URL(r.url()).origin!==origin){await route.abort();return;}
          if(r.method()==='POST')posts++;
          const res=await runtime.app.request(r.url(),{headers:r.headers(),method:r.method(),...(r.method()==='GET'?{}:{body:r.postData()})});
          await route.fulfill({status:res.status,headers:Object.fromEntries(res.headers),body:await res.text()});
        });
        await page.goto(origin);await page.locator('#token').fill(reg.ownerToken);await page.locator('#connect button').click();
        await page.locator('#inbox').getByRole('button',{name:new RegExp(id.slice(0,8))}).click();
        await page.getByText('复核是否换 Agent：',{exact:false}).waitFor({timeout:6000});
        const before=posts;await page.getByRole('button',{name:'发起 Agent 接班',exact:true}).click();
        const dialog=page.getByRole('dialog',{name:'发起 Agent 接班'});await dialog.getByLabel('给新 Agent 的指令').waitFor({timeout:4000});
        expect(await dialog.getByLabel('给新 Agent 的指令').inputValue()).toBe('');
        expect(posts).toBe(before);expect(totals()?.handoffs).toBe(0);
      }finally{await browser.close();}
    }
    await chmod(target,0o600);expect(await hint()).toBeUndefined();
    expect(totals()).toMatchObject({tasks:4,approvals:4,handoffs:0,exits:3});
  }finally{if(server)await server.close();else await app?.close();close?.();db.close();await rm(root,{recursive:true,force:true});}
},45000);
