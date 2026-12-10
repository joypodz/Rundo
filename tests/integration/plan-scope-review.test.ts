import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {expect,it,vi} from 'vitest';
import {SqliteRuntimeLedger} from '../../packages/db/src/runtime/ledger.ts';
import {createRuntimeApp} from '../../apps/server/src/runtime/app.ts';
import {prepareSessionHandoff} from '../../packages/core/src/session/handoff.ts';
import {validHandoffPlan} from '../../packages/db/src/runtime/handoff.ts';

const owner={tenant:'test',actor:'owner'},workspace='test-project',origin='http://127.0.0.1:17384',token='ef'.repeat(32);
async function setup(){
  const db=new DatabaseSync(':memory:');let now=1000;
  const bind=vi.fn(async()=>undefined),clock=()=>now,ledger=new SqliteRuntimeLedger(db,clock);
  const app=createRuntimeApp({db,ownerToken:token,owner,clock,driverId:'local-acp',orchestration:{workspace},hooks:{bind,onText(){}}});
  const call=(id:string,path='',body?:object,headers:Record<string,string>={},host=origin)=>app.app.request(host+'/v1/runtime/tasks/'+id+'/plan'+path,{
    method:body?'POST':'GET',headers:{authorization:'Bearer rundo-owner-'+token,origin,'content-type':'application/json',...headers},...(body?{body:JSON.stringify(body)}:{})});
  const make=(who=owner)=>{
    const {task}=ledger.receive(who,{channel:'web',installation:'runtime',thread:'direct',messageId:randomUUID(),text:'synthetic'},'local-acp',60000,{workspace,mode:'orchestrate'});
    const steps=[{id:randomUUID(),text:'complex high priority synthetic request',enabled:true}];
    const draft=ledger.savePlan(who,task.id,0,steps)!;
    return {id:task.id,draft};
  };
  const confirm=(item:ReturnType<typeof make>,who=owner)=>ledger.confirmPlan(who,item.id,item.draft.revision,item.draft.digest);
  const review=(item:ReturnType<typeof make>)=>({revision:item.draft.revision,digest:item.draft.digest,
    assessment:'scope-increased',action:'record-for-review-only'});
  return {make,confirm,review,call,db,bind,ledger,app,advance(){now+=60001;},rewind(){now=1000;},async close(){await app.close();db.close();}};
}

it('marks only an exact, confirmed owner plan; priority and plan confirmation do not mark, stop or hand off anything',async()=>{
  const s=await setup();
  try{
    const root=s.make(),other=s.make({...owner,actor:'other'});s.confirm(other,{...owner,actor:'other'});
    const input=s.review(root),marker='/scope-review';
    expect((await s.call(root.id,marker,input)).status).toBe(409);
    s.confirm(root);
    const state=async()=>(await(await s.call(root.id)).json()).plan.scopeAssessment;
    expect(await state()).toBe('available');
    for(const [headers,code] of [[{authorization:'bad'},401],[{origin:'https://elsewhere.example'},403],
      [{'sec-fetch-site':'same-site'},403]] as const)expect((await s.call(root.id,marker,input,headers)).status).toBe(code);
    expect((await s.call(root.id,marker,input,{origin:'https://public.example'},'https://public.example')).status).toBe(403);
    expect((await s.call(other.id,marker,s.review(other))).status).toBe(404);
    expect((await s.call(root.id,marker,{...input,action:'start'})).status).toBe(400);
    expect((await s.call(root.id,marker,{...input,targetAgent:'alternate'})).status).toBe(400);
    for(const mismatch of [{revision:2},{digest:'00'.repeat(32)}])expect((await s.call(root.id,marker,{...input,...mismatch})).status).toBe(409);
    const tree=s.ledger.sessionTree(owner,root.id)!,timeline=s.ledger.timeline(owner,root.id);
    const first=await (await s.call(root.id,marker,input)).json();
    expect(first).toEqual({assessment:{state:'recorded',revision:input.revision,digest:input.digest}});
    expect(await (await s.call(root.id,marker,input)).json()).toEqual(first);
    expect(await state()).toBe('recorded');
    const restarted=new SqliteRuntimeLedger(s.db,()=>1000);
    expect(restarted.planScopeAssessment(owner,root.id,workspace)?.state).toBe('recorded');
    expect(restarted.planScopeAssessment(owner,root.id,'wrong-workspace')).toBeUndefined();
    expect(restarted.planScopeAssessment({...owner,tenant:'elsewhere'},root.id,workspace)).toBeUndefined();
    expect(s.ledger.sessionTree(owner,root.id)).toEqual(tree);
    expect(s.ledger.timeline(owner,root.id)).toEqual(timeline);
    await s.app.pump();expect(s.bind).not.toHaveBeenCalled();
    expect(s.db.prepare('SELECT COUNT(*) n FROM runtime_plan_scope_reviews').get()?.n).toBe(1);
    expect(s.db.prepare('SELECT COUNT(*) n FROM runtime_handoffs').get()?.n).toBe(0);
    for(const r of tree){const task=s.ledger.get(owner,r.id)!;expect(task.state).toBe('queued');expect(task.approval?.state).toBe('pending');}
    const stale=s.make();s.confirm(stale);s.advance();
    expect((await s.call(stale.id,marker,s.review(stale))).status).toBe(409);s.rewind();
    expect((await s.call(stale.id,marker,s.review(stale))).status).toBe(409);
    const scope={tenant:owner.tenant,owner:owner.actor,workspace,threadId:'direct'};
    const request={requestId:randomUUID(),nextInstruction:'different job',source:{scope,sessionId:root.id,attemptId:'source',
      agentId:'local-acp',publicSummary:'high priority',configurationRevision:'ab'.repeat(32),access:'unrestricted' as const,
      revision:1,artifacts:[]},target:{scope,agentId:'other',configurationRevision:'bc'.repeat(32),access:'unrestricted' as const}};
    expect(validHandoffPlan(owner,await prepareSessionHandoff({...request,reason:'manual'}))).toBe(true);
    expect(validHandoffPlan(owner,await prepareSessionHandoff({...request,reason:'complexity'}))).toBe(false);
  }finally{await s.close();}
});

type Route={request():{url():string;method():string;headers():Record<string,string>;postData():string|null};abort():Promise<void>;
  fulfill(o:{status:number;headers:Record<string,string>;body:string}):Promise<void>};
const browserTool=process.env.RUNDO_BROWSER_TOOL,executablePath=process.env.RUNDO_BROWSER_EXECUTABLE;
if(browserTool&&executablePath)it('Chromium: explicitly mark a confirmed plan, do not start the parent or its children',async()=>{
  const {chromium}=createRequire(join(browserTool,'fixture.cjs'))('playwright-core'),s=await setup();
  const browser=await chromium.launch({executablePath,chromiumSandbox:true,headless:true,args:['--no-proxy-server','--disable-background-networking']});
  try{
    const root=s.make();s.confirm(root);
    const context=await browser.newContext({serviceWorkers:'block'}),page=await context.newPage();let writes=0;
    await context.route('**/*',async(route:Route)=>{
      const req=route.request(),url=new URL(req.url());if(url.origin!==origin){await route.abort();return;}
      if(req.method()==='POST'&&url.pathname.endsWith('/scope-review'))writes++;
      const r=await s.app.app.request(req.url(),{headers:req.headers(),method:req.method(),...(req.method()==='GET'?{}:{body:req.postData()})});
      await route.fulfill({status:r.status,headers:Object.fromEntries(r.headers),body:await r.text()});
    });
    await page.goto(origin);await page.locator('#token').fill(token);await page.locator('#connect button').click();
    await page.locator('#inbox').getByRole('button',{name:new RegExp(root.id.slice(0,8))}).click();
    const mark=page.getByRole('button',{name:'标记范围已扩大（仅供复核）'});await mark.waitFor();expect(writes).toBe(0);
    await mark.click();await page.getByText('你已标记本版计划范围扩大。',{exact:false}).waitFor();
    expect(writes).toBe(1);expect(s.bind).not.toHaveBeenCalled();expect(s.ledger.get(owner,root.id)?.state).toBe('queued');
  }finally{await browser.close();await s.close();}
},20000);
