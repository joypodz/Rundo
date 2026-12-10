import {DatabaseSync} from 'node:sqlite';
import {http,HttpResponse} from 'msw';
import {setupServer} from 'msw/node';
import {afterAll,afterEach,beforeAll,expect,it,vi} from 'vitest';
import {channelStatusSender} from '../../apps/server/src/gateway/channel-status.ts';
import {intakeReceiptPump} from '../../apps/server/src/gateway/intake-receipts.ts';
import {SqliteRuntimeLedger} from '../../packages/db/src/runtime/ledger.ts';
import {sqliteIntakeReceipts} from '../../packages/db/src/runtime/intake-receipts.ts';
import {mapFixtureOrigins} from '../helpers/msw-loopback.ts';

const fixture='http://127.0.0.1:19153',root='om_signed_root',child='om_provider_child',chat='oc_bound';
const statusToken='preissued_fixture_only',owner={tenant:'fixture',actor:'owner'},sources={feishu:'feishu-live-fixture'};
const registration={installation:'fixture',app:'cli_fixture',tenant:'tenant_fixture',user:'ou_fixture',bot:'ou_bot',chat,
  encryptKey:'synthetic-encryption',verificationToken:'synthetic-verification',statusCardUrl:'https://rundo.example.test/',
  statusToken,liveStatusCard:true,intakeReceipt:true};
const server=setupServer();let restore:()=>void;
beforeAll(()=>{server.listen({onUnhandledFrame:'error'});restore=mapFixtureOrigins(new Map([['https://open.feishu.cn',fixture]]));});
afterEach(()=>{server.resetHandlers();vi.useRealTimers();});
afterAll(()=>{restore();server.close();});

function init(){
  const db=new DatabaseSync(':memory:'),ledger=new SqliteRuntimeLedger(db),store=sqliteIntakeReceipts(db);
  const {task}=ledger.receive(owner,{channel:'feishu',installation:sources.feishu,thread:chat+':'+root,messageId:'intake',
    text:'private synthetic prompt and tool secrets'},'local-acp',900_000,{workspace:'default',mode:'direct',intakeNotice:'accepted'});
  const pump=(options:Partial<typeof registration>={},who=owner)=>
    intakeReceiptPump(channelStatusSender({feishu:{...registration,...options}}),store,who,sources,()=>undefined);
  const state=(next:string)=>db.prepare('UPDATE runtime_tasks SET state=? WHERE id=?').run(next,task.id);
  const row=()=>db.prepare('SELECT phase,shown,target FROM runtime_feishu_live_cards WHERE id=?').get(task.id);
  return {db,task,pump,state,row};
}
type Capture={method:string;path:string;token:string|null;body:string};
function intercept(receive:(req:Capture)=>Response|Promise<Response>){
  const calls:Capture[]=[];
  server.use(http.all('*',async({request})=>{
    const req={method:request.method,path:new URL(request.url).pathname,token:request.headers.get('authorization'),body:await request.text()};
    calls.push(req);
    return receive(req);
  }));
  return calls;
}
const first=()=>HttpResponse.json({code:0,data:{root_id:root,message_id:child,chat_id:chat}});
const base='/open-apis/im/v1/messages/';
it('coalesces durable state changes for 400 ms on exactly the acknowledged child; terminal wins, including across two pumps',async()=>{
  // Leave network/timers real; only the clock which drives the durable throttle is virtual.
  vi.useFakeTimers({toFake:['Date']});const start=Date.now();
  const {db,task,pump,state,row}=init();const a=pump(),b=pump();
  try{
    const calls=intercept(req=>req.method==='POST'?first():HttpResponse.json({code:0,msg:'success'}));
    await a.kick();expect(calls.map(x=>x.path)).toEqual([base+root+'/reply']);
    expect(row()).toMatchObject({phase:'ready',shown:'queued'});
    state('submitting');vi.setSystemTime(start+100);await a.kick();
    state('running');vi.setSystemTime(start+399);await a.kick();
    expect(calls).toHaveLength(1);
    vi.setSystemTime(start+400);await Promise.all([a.kick(),b.kick()]);
    expect(calls[1]).toMatchObject({method:'PATCH',path:base+child,token:'Bearer '+statusToken});
    expect(calls[1]?.body).toContain('执行中');expect(calls[1]?.body).not.toMatch(/正在启动|private synthetic|secret/);
    state('cancel_requested');vi.setSystemTime(start+500);await a.kick();
    state('succeeded');vi.setSystemTime(start+799);await a.kick();
    const other=pump({}, {tenant:owner.tenant,actor:'other'}),rebound=pump({tenant:'another_tenant'});
    vi.setSystemTime(start+800);await other.kick();await rebound.kick();expect(calls).toHaveLength(2);
    await Promise.all([a.kick(),b.kick()]);
    expect(calls[2]?.body).toContain(task.id+'：已完成');expect(calls[2]?.body).not.toContain('正在取消');
    expect(row()).toMatchObject({phase:'done',shown:'succeeded'});
    state('running');vi.setSystemTime(start+2000);await a.kick();expect(calls).toHaveLength(3);
    await other.close();await rebound.close();
  }finally{await a.close();await b.close();db.close();}
});
it.each(['ambiguous first','ambiguous edit','disabled'] as const)('never retries or invents a card after %s',async(mode)=>{
  vi.useFakeTimers({toFake:['Date']});const start=Date.now();
  const {db,pump,state,row}=init(),options={liveStatusCard:mode!=='disabled'},a=pump(options);
  try{
    const calls=intercept(req=>req.method==='POST'&&mode!=='ambiguous first'?first():HttpResponse.json({code:15},{status:502}));
    await a.kick();state('running');vi.setSystemTime(start+401);await a.kick();
    await a.close();const reopen=pump(options);state('succeeded');vi.setSystemTime(start+5000);await reopen.kick();
    expect(calls.map(x=>x.method)).toEqual(mode==='ambiguous edit'?['POST','PATCH']:['POST']);
    if(mode==='ambiguous edit')expect(row()?.phase).toBe('review');else expect(row()).toBeUndefined();
    await reopen.close();
  }finally{await a.close();db.close();}
});

it('serializes an in-flight progress write before the terminal edit and never writes stale progress after it',async()=>{
  vi.useFakeTimers({toFake:['Date']});const start=Date.now();
  const {db,pump,state,row}=init(),a=pump(),b=pump(),entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
  try{
    let writes=0;
    const calls=intercept(async req=>{
      if(req.method==='POST')return first();
      if(++writes===1){entered.resolve();await release.promise;}
      return HttpResponse.json({code:0});
    });
    await a.kick();state('running');vi.setSystemTime(start+400);const inflight=a.kick();
    await entered.promise;state('failed');vi.setSystemTime(start+800);await b.kick();
    expect(calls).toHaveLength(2);
    release.resolve();await inflight;expect(row()?.phase).toBe('ready');
    vi.setSystemTime(start+1200);await b.kick();
    expect(calls).toHaveLength(3);expect(calls[2]?.body).toContain('未完成');expect(row()?.phase).toBe('done');
  }finally{release.resolve();await a.close();await b.close();db.close();}
});
