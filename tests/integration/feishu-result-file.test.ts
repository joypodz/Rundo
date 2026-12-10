import {createRequire} from 'node:module';
import {join} from 'node:path';
import {readFile} from 'node:fs/promises';
import {DatabaseSync} from 'node:sqlite';
import {http,HttpResponse} from 'msw';
import {setupServer} from 'msw/node';
import {afterAll,afterEach,beforeAll,expect,it} from 'vitest';
import {createRuntimeApp} from '../../apps/server/src/runtime/app.ts';
import {channelStatusSender} from '../../apps/server/src/gateway/channel-status.ts';
import {intakeReceiptPump} from '../../apps/server/src/gateway/intake-receipts.ts';
import {SqliteRuntimeLedger} from '../../packages/db/src/runtime/ledger.ts';
import {sqliteIntakeReceipts} from '../../packages/db/src/runtime/intake-receipts.ts';
import {mapFixtureOrigins} from '../helpers/msw-loopback.ts';

const server=setupServer(),fixture='http://127.0.0.1:19154';let restore:()=>void;
beforeAll(()=>{server.listen({onUnhandledFrame:'error'});restore=mapFixtureOrigins(new Map([['https://open.feishu.cn',fixture]]));});
afterEach(()=>server.resetHandlers());afterAll(()=>{restore();server.close();});
it.each([4000,4001])('keeps %d Unicode code points owner-only: send a locator only above the boundary',async n=>{
  const db=new DatabaseSync(':memory:');let now=5000;
  const owner={tenant:'tenant',actor:'owner'},key='c0'.repeat(32),headers={authorization:'Bearer rundo-owner-'+key};
  const feishu={installation:'fx',app:'cli_fixture',tenant:'tenant_fixture',user:'ou_sender',bot:'ou_bot',chat:'oc_group',
    statusToken:'this_is_synthetic_only',statusCardUrl:'https://rundo.example.test/',intakeReceipt:true,liveStatusCard:true,
    encryptKey:'synthetic-encryption',verificationToken:'synthetic-verification'};
  const options={db,owner,ownerToken:key,driverId:'local-acp',clock:()=>now,feishu,hooks:{async bind(){return undefined;},onText(){}}};
  const r=createRuntimeApp(options),ledger=new SqliteRuntimeLedger(db,()=>now),installation='feishu-live-fx';
  const notices=intakeReceiptPump(channelStatusSender({feishu}),sqliteIntakeReceipts(db),owner,{feishu:installation},()=>undefined,()=>now);
  const until=new Set<ReturnType<typeof createRuntimeApp>>([r]);
  try{
    const emitted:{path:string;method:string;body:string}[]=[];
    server.use(http.all('*',async({request})=>{
      emitted.push({method:request.method,path:new URL(request.url).pathname,body:await request.text()});
      return request.method==='POST'?HttpResponse.json({code:0,data:{message_id:'om_unique_child',root_id:'om_root',chat_id:'oc_group'}}):
        HttpResponse.json({code:0});
    }));
    const {task}=ledger.receive(owner,{channel:'feishu',installation,thread:'oc_group:om_root',messageId:'evt',text:'private prompt never in card'},
      'local-acp',900_000,{workspace:'default',mode:'direct',intakeNotice:'accepted'});
    await notices.kick();expect(emitted).toHaveLength(1);
    const gate=task.approval!;
    ledger.decideApproval(owner,task.id,{approvalId:gate.id,actionDigest:gate.actionDigest,decision:'approve'});
    ledger.begin(owner,task.id);ledger.attach(owner,task.id,'visible-run');
    const result='🧪'.repeat(n-2)+'末尾';
    expect(ledger.appendOutput(owner,task.id,'visible-run','msg-A','🧪'.repeat(n-2))).toBe(true);
    expect(ledger.appendOutput(owner,task.id,'visible-run','msg-B','末尾')).toBe(true);
    db.prepare('INSERT INTO runtime_output VALUES(?,?,?,?,?,?)').run(task.id,3,'previous-run','foreign','old private run',15);
    ledger.finish(owner,task.id,'visible-run',{state:'succeeded',summary:'internal provider diagnostic: do not publish'});
    const api='/v1/runtime/tasks/'+task.id+'/feishu-result';
    // Terminal state alone does not grant access to the card link or emit another message.
    expect((await r.app.request(api,{headers})).status).toBe(404);
    now+=400;await notices.kick();expect(emitted.map(x=>x.method)).toEqual(['POST','PATCH']);
    const card=JSON.parse(JSON.parse(emitted[1]!.body).content);
    const url=new URL(card.body.elements[0].behaviors[0].default_url);
    expect(url.href).toBe(feishu.statusCardUrl+(n>4000?'#rundo-result='+task.id:''));
    expect(emitted[1]!.path).toBe('/open-apis/im/v1/messages/om_unique_child');
    for(const {body} of emitted){
      expect(body).not.toMatch(/🧪|末尾|provider diagnostic|old private run|private prompt|rundo-owner|Bearer|visible-run/);
      expect(Buffer.byteLength(body)).toBeLessThan(30_000);
    }
    expect((await r.app.request(api)).status).toBe(401);
    expect((await r.app.request(api,{headers:{...headers,origin:'https://other.invalid','sec-fetch-site':'cross-site'}})).status).toBe(403);
    const res=await r.app.request(api,{headers:{...headers,origin:'https://rundo.example.test','sec-fetch-site':'same-origin'}});
    expect(res.status).toBe(n>4000?200:404);
    if(n>4000){
      expect(res.headers.get('content-disposition')).toBe('attachment; filename="rundo-result.txt"');
      expect(res.headers.get('cache-control')).toBe('no-store');expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(await res.text()).toBe(result);
      for(const opts of [{...options,owner:{tenant:'other',actor:'owner'}},{...options,feishu:{...feishu,tenant:'tenant_different'}}]){
        const fork=createRuntimeApp(opts);until.add(fork);
        expect((await fork.app.request(api,{headers})).status).toBe(404);
      }
    }
    const manual=()=>r.app.request('/v1/runtime/tasks/'+task.id+'/send-status',{method:'POST',headers,body:JSON.stringify({state:'succeeded'})});
    expect((await manual()).status).toBe(200);expect((await manual()).status).toBe(409);
    expect(emitted).toHaveLength(3);
    expect(JSON.parse(JSON.parse(emitted[2]!.body).content).body.elements[0].behaviors[0].default_url).toBe(url.href);
  }finally{await notices.close();for(const app of until)await app.close();db.close();}
});

const tool=process.env.RUNDO_BROWSER_TOOL,executablePath=process.env.RUNDO_BROWSER_EXECUTABLE;
type Route={request():{url():string;method():string;headers():Record<string,string>;postData():string|null};
  abort():Promise<void>;fulfill(options:{status:number;headers:Record<string,string>;body:Buffer}):Promise<void>};
if(tool&&executablePath)it('Chromium: a result locator reads nothing before login and click, then downloads only authorized text',async()=>{
  const {chromium}=createRequire(join(tool,'proof.cjs'))('playwright-core');
  const browser=await chromium.launch({executablePath,chromiumSandbox:true,headless:true,args:['--no-proxy-server','--disable-background-networking']});
  const db=new DatabaseSync(':memory:'),owner={tenant:'fixture',actor:'owner'},key='a3'.repeat(32),origin='https://rundo.example.test';
  const feishu={installation:'fx',app:'cli_fixture',tenant:'tenant_fixture',user:'ou_owner',bot:'ou_bot',chat:'oc_group',
    statusToken:'synthetic_credential',statusCardUrl:origin+'/',intakeReceipt:true,liveStatusCard:true,encryptKey:'synthetic-encryption',verificationToken:'synthetic-verification'};
  const runtime=createRuntimeApp({db,feishu,driverId:'local-acp',owner,ownerToken:key,hooks:{async bind(){return undefined;},onText(){}}});
  try{
    const repo=new SqliteRuntimeLedger(db,()=>1000),store=sqliteIntakeReceipts(db),installation='feishu-live-fx';
    const scope=channelStatusSender({feishu})!.liveBinding!;
    const {task}=repo.receive(owner,{channel:'feishu',installation,thread:'oc_group:om_root',messageId:'evt',text:'private task'},
      'local-acp',90_000,{workspace:'default',mode:'direct',intakeNotice:'accepted'});
    const notice=store.take(owner,{feishu:installation},1000)!;store.settle(owner,task.id,'sent');
    await store.liveCards.bind(owner,notice,'om_confirmed',scope,1000);
    const text='🧪'.repeat(4001);
    db.prepare("UPDATE runtime_tasks SET state='succeeded',external_id='one' WHERE id=?").run(task.id);
    db.prepare('INSERT INTO runtime_output VALUES(?,?,?,?,?,?)').run(task.id,1,'one','m',text,Buffer.byteLength(text));
    const claim=(await store.liveCards.take(owner,installation,scope,1400))!;await store.liveCards.settle(owner,claim,true,1400);
    const context=await browser.newContext({serviceWorkers:'block'}),reads:string[]=[];
    await context.route('**/*',async(route:Route)=>{
      const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();
      if(url.pathname.endsWith('/feishu-result'))reads.push(req.headers().authorization??'');
      const res=await runtime.app.request(req.url(),{method:req.method(),headers:req.headers(),body:req.postData()??undefined});
      return route.fulfill({status:res.status,headers:Object.fromEntries(res.headers),body:Buffer.from(await res.arrayBuffer())});
    });
    const page=await context.newPage();page.setDefaultTimeout(6000);
    await page.goto(origin+'/#rundo-result='+task.id);
    const button=page.locator('#feishu-result-file');expect(await button.isVisible()).toBe(false);
    await page.locator('#token').fill(key);await page.locator('#connect button').click();await button.waitFor();
    expect(reads).toEqual([]);
    const pending=page.waitForEvent('download');await button.click();const download=await pending;
    expect(download.suggestedFilename()).toBe('rundo-result.txt');
    expect(await readFile(await download.path(),'utf8')).toBe(text);expect(reads).toEqual(['Bearer rundo-owner-'+key]);
    expect(await page.locator('body').innerText()).not.toContain('🧪');
    await context.close();
  }finally{await browser.close();await runtime.close();db.close();}
},20_000);
