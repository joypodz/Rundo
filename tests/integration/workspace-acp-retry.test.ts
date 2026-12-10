import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {it,expect,vi} from 'vitest';
import {SqliteRuntimeLedger} from '../../packages/db/src/runtime/ledger.ts';
import {createRuntimeApp} from '../../apps/server/src/runtime/app.ts';

const origin='http://127.0.0.1:19304',base='/v1/runtime/tasks',token='bc'.repeat(32);
const owner={tenant:'fixtures',actor:'owner'},enrollment={workspace:'demo',configurationRevision:'ac'.repeat(32)};
const selection={v:1 as const,configurationRevision:enrollment.configurationRevision,
  model:{configId:'m',value:'fixture/model'},effort:{configId:'reason',value:'high'}};
async function setup(){
  const db=new DatabaseSync(':memory:');let now=1000,current=true;
  const ledger=new SqliteRuntimeLedger(db,()=>now);
  const source={...enrollment,agentLabel:'fixture',current:()=>current,inspect:async()=>({configured:false,models:[]})};
  const bind=vi.fn(async()=>undefined);
  const runtime=createRuntimeApp({db,ownerToken:token,owner,driverId:'local-acp',clock:()=>now,handoffSource:enrollment,
    acpOptionSource:source as unknown as NonNullable<Parameters<typeof createRuntimeApp>[0]['acpOptionSource']>,
    hooks:{selectedEnrollment:enrollment,bind,onText(){}}});
  function failed(who=owner,retired=true){
    const {task}=ledger.receive(who,{channel:'web',installation:'runtime',thread:'direct',messageId:randomUUID(),text:'private frozen instruction'},
      'local-acp',900000,{workspace:enrollment.workspace,mode:'direct',acpSelection:selection});
    const {id:approvalId,actionDigest}=task.approval!;
    ledger.decideApproval(who,task.id,{approvalId,actionDigest,decision:'approve'});
    const claim=ledger.beginSelectedAcp(who,task.id,enrollment)!,externalId=randomUUID();
    ledger.selectedAcpAdmission(who,task.id,claim.claimId,enrollment,true);ledger.attachSelectedAcp(who,task.id,claim.claimId,externalId);
    ledger.recordFinal(who,task.id,externalId,{state:'failed',summary:'secret provider text'});ledger.applyFinal(who,task.id);
    if(retired)ledger.recordAcpRetirement(who,{runId:task.id,externalId,receiptId:randomUUID(),workspace:enrollment.workspace,
      owner:who.actor,sessionId:'synthetic',backgroundClear:true,processGroupGone:true,sourceConfigurationRevision:enrollment.configurationRevision});
    return task.id;
  }
  const id=failed(),path=base+'/'+id;
  const read=(url:string,body?:object,headers:Record<string,string>={},host=origin)=>runtime.app.request(host+url,{
    method:body?'POST':'GET',headers:{authorization:'Bearer rundo-owner-'+token,origin,'content-type':'application/json',...headers},
    ...(body?{body:JSON.stringify(body)}:{})});
  return {db,runtime,ledger,id,path,bind,read,failed,advance(){now+=180001;},revoke(){current=false;},
    async close(){await runtime.close();db.close();}};
}
it('owner-only read preview is separate from a scoped confirmation, receipt recovery and launch',async()=>{
  const s=await setup();
  try{
    const r=s.path+'/retry',foreign=base+'/'+s.failed({...owner,actor:'other'})+'/retry',ambiguous=base+'/'+s.failed(owner,false)+'/retry';
    for(const [url,body,headers,code] of [[r,undefined,{authorization:'bad'},401],
      [r+'/preview',{},{origin:'https://untrusted.example'},403],[r+'/preview',{},{'sec-fetch-site':'same-site'},403],
      [foreign,undefined,{},404],[foreign+'/preview',{},{},404],[ambiguous,undefined,{},404]] as const)
      expect((await s.read(url,body,headers,origin)).status).toBe(code);
    expect((await s.read(r+'/preview',{}, {origin:'https://public.example'},'https://public.example')).status).toBe(403);
    expect(await (await s.read(r)).json()).toEqual({state:'available'});
    const detail=await (await s.read(s.path)).json();
    expect(detail.task.retry).toEqual({state:'available'});expect(JSON.stringify(detail)).not.toContain('private frozen instruction');
    const first=await (await s.read(r+'/preview',{})).json();
    expect(first).toMatchObject({state:'preview',model:selection.model,effort:selection.effort,text:'private frozen instruction'});
    const input=(preview:{expiresAt:number;digest:string})=>({action:'create-pending-retry',expiresAt:preview.expiresAt,digest:preview.digest});
    expect((await s.read(r+'/confirm',{...input(first),text:'replacement'})).status).toBe(400);
    expect((await s.read(r+'/confirm',{...input(first),digest:'00'.repeat(32)})).status).toBe(409);
    expect((await s.read(foreign+'/confirm',input(first))).status).toBe(404);
    s.advance();expect((await s.read(r+'/confirm',input(first))).status).toBe(409);
    expect(await (await s.read(r)).json()).toEqual({state:'available'});
    const second=await (await s.read(r+'/preview',{})).json();
    const made=await s.read(r+'/confirm',input(second));expect(made.status).toBe(201);
    const ticket=await made.json();expect(ticket).toEqual({state:'existing',taskId:expect.any(String)});
    expect(await (await s.read(r)).json()).toEqual(ticket);
    const duplicate=await s.read(r+'/confirm',input(second));expect(duplicate.status).toBe(200);expect(await duplicate.json()).toEqual(ticket);
    await s.runtime.pump();expect(s.bind).not.toHaveBeenCalled();
    expect((await (await s.read(base+'/'+ticket.taskId)).json()).task).toMatchObject({state:'queued',approval:{state:'pending'},
      promptReview:{text:first.text},acpSelection:selection});
    s.revoke();expect((await s.read(r+'/confirm',input(second))).status).toBe(409);
    expect((await s.read(r)).status).toBe(404);
  }finally{await s.close();}
});

type Wire={request():{url():string;method():string;headers():Record<string,string>;postData():string|null};
  abort():Promise<void>;fulfill(o:{status:number;headers:Record<string,string>;body:string}):Promise<void>};
const tool=process.env.RUNDO_BROWSER_TOOL,executablePath=process.env.RUNDO_BROWSER_EXECUTABLE;
if(tool&&executablePath)it('Chromium: preview and confirm a retry once, recover a lost response via GET, open but never approve',async()=>{
  const {chromium}=createRequire(join(tool,'proof.cjs'))('playwright-core'),s=await setup();
  const browser=await chromium.launch({executablePath,chromiumSandbox:true,headless:true,args:['--no-proxy-server','--disable-background-networking']});
  try{
    const context=await browser.newContext({serviceWorkers:'block'}),page=await context.newPage();let creates=0,checks=0,approvals=0;
    await context.route('**/*',async(route:Wire)=>{
      const req=route.request(),url=new URL(req.url());if(url.origin!==origin){await route.abort();return;}
      const method=req.method(),resp=await s.runtime.app.request(url.href,{method,headers:req.headers(),...(method==='GET'?{}:{body:req.postData()})});
      if(url.pathname.endsWith('/approval')&&method==='POST')approvals++;
      if(url.pathname.endsWith('/retry/confirm')){creates++;expect(resp.status).toBe(201);await route.abort();return;}
      if(creates&&url.pathname.endsWith('/retry')&&method==='GET')checks++;
      await route.fulfill({status:resp.status,headers:Object.fromEntries(resp.headers),body:await resp.text()});
    });
    const errs:string[]=[];page.on('pageerror',(error:Error)=>errs.push(error.message));
    await page.goto(origin);await page.locator('#token').fill(token);await page.locator('#connect button').click();
    await page.locator('#inbox').getByRole('button',{name:new RegExp(s.id.slice(0,8))}).click();
    const box=page.locator('#acp-retry-review');
    await box.getByRole('button',{name:'预览重试'}).click();
    await box.getByText('private frozen instruction',{exact:false}).waitFor();
    expect(creates).toBe(0);await box.getByRole('button',{name:'确认创建待审批重试'}).click();
    await box.getByRole('button',{name:'查看重试任务'}).waitFor();
    expect(creates).toBe(1);expect(checks).toBe(1);expect(approvals).toBe(0);
    await box.getByRole('button',{name:'查看重试任务'}).click();
    await page.locator('#prompt-review-text').getByText('private frozen instruction').waitFor();
    expect(await page.locator('#phase').textContent()).toContain('待审批');
    expect(s.bind).not.toHaveBeenCalled();expect(errs).toEqual([]);
  }finally{await browser.close();await s.close();}
},20_000);
