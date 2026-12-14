import {randomUUID} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {http,HttpResponse} from 'msw';
import {setupServer} from 'msw/node';
import {afterAll,afterEach,beforeAll,expect,it,vi} from 'vitest';
import {mapFixtureOrigins} from '../helpers/msw-loopback.ts';
import {directoryLab,origin,routes} from '../helpers/runtime-proof/directory.ts';
import {callback,dingConfig,TestStream} from '../helpers/dingtalk-stream.ts';
import {createRuntimeApp} from '../../apps/server/src/runtime/app.ts';
import {createPostgresRuntimeApp} from '../../apps/server/src/runtime/postgres-app.ts';
import {postgresRuntimeMigration,type RuntimePostgres} from '../../packages/db/src/runtime/postgres.ts';
import {postgresStatusDeliveryMigration} from '../../packages/db/src/runtime/status-delivery.ts';
import {enrollLocalRuntime} from '../../apps/server/src/runtime/local-enrollment.ts';

vi.mock('ws',async()=>({WebSocket:(await import('../helpers/dingtalk-stream.ts')).TestStream}));
const server=setupServer(),fixture='http://127.0.0.1:19183/v1.0';
let restore:()=>void;
beforeAll(()=>{server.listen({onUnhandledFrame:'error'});restore=mapFixtureOrigins(new Map([['https://api.dingtalk.com','http://127.0.0.1:19183']]));});
afterEach(()=>{server.resetHandlers();TestStream.current=undefined;});
afterAll(()=>{restore();server.close();});

type Post={path:string;text:string;chat?:string;users?:string[]};
function intercept(send?:(post:Post)=>Promise<Response>){
  const posts:Post[]=[],logins:object[]=[],tokens:object[]=[];
  server.use(http.post(fixture+'/gateway/connections/open',async({request})=>{
    logins.push(await request.json() as object);
    return HttpResponse.json({ticket:'temporary-fixture-ticket',endpoint:'wss://wss-open-connection.dingtalk.com/connect'});
  }),http.post(fixture+'/oauth2/accessToken',async({request})=>{
    tokens.push(await request.json() as object);
    return HttpResponse.json({accessToken:'synthetic-only-token',expireIn:7200});
  }),http.post(fixture+'/robot/*',async({request})=>{
    const body=await request.json() as {userIds?:string[];openConversationId?:string;msgKey:string;msgParam:string;robotCode:string};
    expect(body.robotCode).toBe(dingConfig.clientId);
    expect(request.headers.get('x-acs-dingtalk-access-token')).toBe('synthetic-only-token');
    expect(body.msgKey).toBe('sampleText');
    const record={path:new URL(request.url).pathname,text:JSON.parse(body.msgParam).content,chat:body.openConversationId,users:body.userIds};
    posts.push(record);
    return send?send(record):HttpResponse.json({processQueryKey:'accepted-by-api'});
  }));
  return {posts,logins,tokens};
}

async function setup(postgres?:RuntimePostgres){
  const lab=await directoryLab(),peer=fileURLToPath(new URL('../helpers/runtime-proof/hold-peer.mjs',import.meta.url));
  const start=async(override:Partial<typeof dingConfig>&{groupNames?:Record<string,string>}={},multi=false)=>{
    const telegram=multi?{installation:'second-source',user:'1144',chat:'1144',topic:'0',
      bot:'fixturebot',webhookSecret:'additional_fixture_never_live'}:undefined;
    const host=await enrollLocalRuntime({...lab.config,additionalAgents:undefined,agent:{...lab.config.agent,args:[peer,lab.dir]},
      telegram,dingtalk:{...dingConfig,...override}},'sqlite');
    const options={owner:host.owner,ownerToken:host.ownerToken,driverId:'local-acp',dingtalk:host.dingtalk,telegram:host.telegram,
      localExecutionAvailable:host.localExecutionAvailable,acpOptionSource:host.acpOptionSource,
      hooks:{selectedEnrollment:host.selectedEnrollment,bind:host.bind,onText(){},reconcileResult:host.reconcileResult}};
    const runtime=postgres?createPostgresRuntimeApp({store:postgres,...options}):createRuntimeApp({db:lab.db,...options});
    const headers={authorization:'Bearer rundo-owner-'+host.ownerToken,origin,'sec-fetch-site':'same-origin','content-type':'application/json'};
    const call=(path:string,body?:unknown,extra:Record<string,string>={})=>runtime.app.request(origin+routes+path,
      {method:body?'POST':'GET',headers:{...headers,...extra},body:body?JSON.stringify(body):undefined});
    const get=async(path:string)=>(await call(path)).json();
    const connection=async()=>{
      const previous=TestStream.current;
      runtime.startChannels!();
      await vi.waitFor(()=>expect(TestStream.current).not.toBe(previous));
      const stream=TestStream.current!;
      const push=async(raw:string,code=200)=>{
        const n=stream.sent.length;
        stream.push(raw);
        await vi.waitFor(()=>expect(stream.sent).toHaveLength(n+1));
        const data=JSON.parse(stream.sent[n]);
        expect(data).toMatchObject({code,headers:{messageId:JSON.parse(raw).headers.messageId}});
        expect(JSON.stringify(data)).not.toMatch(/synthetic|Burst|staff-owner/);
      };
      return {stream,push};
    };
    async function approve(id:string){
      const {task}=await get('/'+id);
      const {id:approvalId,actionDigest}=task.approval;
      expect((await call('/'+id+'/approval',{approvalId,actionDigest,decision:'approve'})).status).toBe(200);
    }
    return {runtime,host,connection,get,call,approve,async close(){await runtime.close();host.close();}};
  };
  return {...lab,start,release:(n:number)=>writeFile(join(lab.dir,'release-'+n),'ok')};
}

it('round trips overlapping direct, mentioned group and Web work without echo, leakage or an extra scheduler tick',async()=>{
  const {posts,logins,tokens}=intercept(),lab=await setup(),s=await lab.start();
  try{
    expect((await s.call('/origins',undefined,{authorization:'Bearer invalid'})).status).toBe(401);
    expect((await s.call('/origins',undefined,{origin:'https://different.invalid'})).status).toBe(403);
    expect((await s.call('/origins?lane=attention&after=bad')).status).toBe(400);
    expect((await s.call('/origins?source=dingtalk')).status).toBe(400);
    expect((await s.runtime.app.request('/v1/runtime/channels/dingtalk/events',{method:'POST',body:callback(1)})).status).toBe(404);
    await writeFile(join(lab.dir,'private-frames'),'yes');
    const {stream,push}=await s.connection();
    expect(logins).toHaveLength(1);
    expect(logins[0]).toMatchObject({subscriptions:[{type:'CALLBACK',topic:'/v1.0/im/bot/messages/get'}]});
    expect(stream.url).toBe('wss://wss-open-connection.dingtalk.com/connect?ticket=temporary-fixture-ticket');
    const initial=await s.get('/origins');
    expect(initial).toMatchObject({dingTalkConnected:true,counts:[]});
    await push(callback(3,true,{isInAtList:false}));
    await push(callback(4,true,{senderStaffId:'other'}));
    const read=s.get('/origins?since='+initial.version);
    await push(callback(0));
    expect((await read).counts).toEqual([{source:'dingtalk',audience:'direct',lane:'attention',count:1}]);
    await push(callback(0));await push(callback(1,true));
    await push(callback(1,true,{text:{content:'cannot replace'}}),500);
    expect(posts).toHaveLength(0);
    const activity=await s.get('/origins?lane=attention');
    expect(activity.items).toHaveLength(2);
    const inbox=await s.get(''),chat=await s.get('?view=chat');
    expect(inbox.items).toHaveLength(2);expect(chat).toMatchObject({items:[],originActivity:1});
    expect(JSON.stringify([inbox,chat,activity])).not.toMatch(/Burst|cidTeam|cidPrivate|staff-owner|ticket|do-not-copy|never-store/);
    const dm=activity.items.find((it:{audience:string})=>it.audience==='direct');
    const room=activity.items.find((it:{audience:string})=>it.audience==='group');
    expect(dm.mode).toBe('answer');expect(room.mode).toBe('status');
    const review=await s.get('/'+dm.id+'?view=origin');
    expect(review.task.promptReview).toEqual({text:'Burst-0',actionDigest:review.task.approval.actionDigest});
    const wrong=await s.call('/'+room.id+'/approval',{approvalId:review.task.approval.id,
      actionDigest:review.task.approval.actionDigest,decision:'approve'});
    expect(wrong.status).toBe(409);
    await s.runtime.pump();
    await vi.waitFor(()=>expect(posts).toHaveLength(2));
    await vi.waitFor(()=>expect(lab.db.prepare("SELECT count(*) AS n FROM runtime_intake_receipts WHERE state='sent'").get()?.n).toBe(2));
    expect(posts.every(p=>p.text.includes('已接单'))).toBe(true);
    const web=await (await s.call('',{text:'Burst-2',messageId:randomUUID()})).json();
    expect((await s.call('/'+web.task.id+'?view=origin')).status).toBe(404);
    const combined=await s.get('/activity?lane=overview&source=all');
    expect(combined.groups[0].items.map((it:{id:string})=>it.id).sort()).toEqual([web.task.id,dm.id,room.id].sort());
    const isolated=await s.get('/activity?lane=overview&source=web');
    expect(isolated.groups[0].items).toMatchObject([{id:web.task.id}]);
    const channels=await s.get('/activity?lane=overview&source=dingtalk');
    expect(channels.groups[0].items).toHaveLength(2);
    expect((await s.call('/activity?lane=overview&source=dingtalk&titles=1')).status).toBe(400);
    expect((await s.call('/'+dm.id+'/overview')).status).toBe(404);
    expect((await s.call('/'+web.task.id+'/overview?view=origin')).status).toBe(404);
    const metadata=await s.get('/'+dm.id+'/overview?view=origin');
    expect(metadata).toMatchObject({task:{id:dm.id,attention:'task',approved:false},origin:{mode:'answer',source:'dingtalk'}});
    expect(JSON.stringify([metadata,combined,isolated,channels])).not.toMatch(/Burst|cidTeam|cidPrivate|staff-owner|ticket|actionDigest|approvalId|externalId|promptReview|thread/);
    for(const row of [dm,room,web.task])await s.approve(row.id);
    await s.runtime.pump();
    expect((await s.get('/origins?lane=running')).items).toHaveLength(2);
    await lab.release(1);
    await vi.waitFor(()=>expect(posts).toHaveLength(3));
    expect(posts[2]).toMatchObject({path:'/v1.0/robot/groupMessages/send',chat:'cidTeam=='});
    expect(posts[2].text).toContain('已完成');expect(posts[2].text).not.toContain('回复');
    expect((await s.get('/'+dm.id)).task.state).toBe('running');
    await lab.release(2);
    await vi.waitFor(async()=>expect((await s.get('/'+web.task.id)).task.state).toBe('succeeded'));
    await lab.release(0);
    await vi.waitFor(()=>expect(posts).toHaveLength(4));
    expect(posts[3]).toMatchObject({users:['staff-owner'],path:'/v1.0/robot/oToMessages/batchSend'});
    expect(posts[3].text).toContain('回复 0');
    expect(JSON.stringify(posts)).not.toMatch(/回复 1|回复 2|Burst-|ticket|credential|never-store|do-not-copy/);
    const exposed=[posts,await s.get('?view=chat'),await s.get('/'+dm.id+'?view=origin'),
      lab.db.prepare('SELECT * FROM runtime_output').all(),lab.db.prepare('SELECT * FROM runtime_tool_activity').all()];
    expect(JSON.stringify(exposed)).not.toMatch(/SYNTHETIC-(?:THOUGHT|TOOL)-SECRET/);
    expect(tokens).toHaveLength(1);
    await vi.waitFor(async()=>expect((await s.get('/'+dm.id+'?view=origin')).statusDelivery).toBe('sent'));
    expect((await s.get('/origins?lane=history')).items).toHaveLength(2);
    const delivered=await s.get('/'+dm.id+'/overview?view=origin');
    expect(delivered).toMatchObject({task:{state:'succeeded'},origin:{delivered:'answer'},delivery:'sent'});
    expect(JSON.stringify(delivered)).not.toMatch(/Burst|回复 0|cidPrivate|staff-owner|actionDigest|approvalId/);
    expect((await s.get('/activity?lane=history')).items).toHaveLength(1);
    expect((await s.call('/'+dm.id+'/send-status',{state:'succeeded'})).status).toBe(409);
    await s.runtime.pump();await s.close();
    const recovered=await lab.start();
    try{
      await recovered.runtime.pump();
      expect((await recovered.get('/'+dm.id)).statusDelivery).toBe('sent');
    }finally{await recovered.close();}
    expect(posts).toHaveLength(4);
    expect(JSON.stringify(lab.db.prepare('SELECT * FROM runtime_origin_routes').all())).not.toMatch(/Burst-|private|credential|session|回复/i);
  }finally{await s.close();await lab.close();}
});

const tool=process.env.RUNDO_BROWSER_TOOL,executablePath=process.env.RUNDO_BROWSER_EXECUTABLE;
if(tool&&executablePath)it.each([1200,768,386])('Chromium %i: channel activity is explicit, the Web draft and conversation survive a decision',async width=>{
  const {createRequire}=await import('node:module');
  const {listenRuntimeLoopback}=await import('../../apps/server/src/runtime/loopback.ts');
  const {chromium}=createRequire(join(tool,'proof.cjs'))('playwright-core');
  const browser=await chromium.launch({executablePath,headless:true,chromiumSandbox:true,
    args:['--disable-background-networking','--no-proxy-server','--disable-extensions']});
  const {posts}=intercept(),lab=await setup();
  const multi=width===768;
  const s=await lab.start({groupNames:{'cidTeam==':'产品群'}},multi),{push}=await s.connection();
  const groupTask='整理一下发票导出样表。',directTask='帮我列出客户对账要核对的项目。';
  const draft='再看看下周的发布计划';
  const listener=await listenRuntimeLoopback(s.runtime);
  const context=await browser.newContext({locale:'zh-CN',colorScheme:width===386?'dark':'light',serviceWorkers:'block',
    viewport:{width,height:810}});
  const faults:string[]=[],writes:string[]=[],details:string[]=[];
  // Hold the subscription behind both callbacks. An explicit question must
  // read the current counts even while the passive badge still shows none.
  const poll=Promise.withResolvers<void>(),resume=Promise.withResolvers<void>(),answer=Promise.withResolvers<void>();
  let summaries=0;
  const page=await context.newPage();
  page.on('pageerror',(error:Error)=>faults.push(error.message));
  page.setDefaultTimeout(6500);
  const l=(key:string)=>page.locator('#chat-'+key);
  const shot=async(part:string)=>{
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    if(process.env.RUNDO_BROWSER_PROOFS)await page.screenshot({animations:'disabled',path:join(process.env.RUNDO_BROWSER_PROOFS,'im-'+width+'-'+part+'.png')});
  };
  try{
    await context.route('**/*',async(route:{request():{url():string;method():string};abort():Promise<void>;continue():Promise<void>})=>{
      const r=route.request(),url=new URL(r.url());
      if(url.origin!==listener.url){faults.push('unexpected host');return route.abort();}
      if(url.pathname===routes+'/origins'){
        if(multi&&url.searchParams.has('since')){poll.resolve();await resume.promise;}
        if(!url.search&&++summaries===2&&multi)await answer.promise;
      }
      if(r.method()==='POST')writes.push(url.pathname);
      if(url.searchParams.get('view')==='origin'||url.pathname.endsWith('/output'))details.push(url.pathname);
      return route.continue();
    });
    await page.goto(listener.url+'/chat');
    await l('token').fill(s.host.ownerToken);
    await l('connect button').click();
    const input=l('message');
    await input.fill('你好');await input.press('Enter');
    await l('thread').getByText(/我在。/).waitFor();
    if(multi)await poll.promise;
    await push(callback(0,false,{text:{content:directTask}}));await push(callback(1,true,{text:{content:groupTask}}));
    if(!multi)await l('activity').getByText('待处理').waitFor({state:'attached'});
    await expect.poll(()=>l('channel-filter option').count()).toBe(multi?5:3);
    await input.fill('钉钉有哪些待办？');await input.press('Enter');
    if(multi)await l('thread').getByText('正在核对渠道待办…').waitFor();
    await input.fill(draft);answer.resolve();
    await l('thread').getByText('钉钉有 2 项待确认。').waitFor();
    expect(summaries).toBe(2);
    expect(await input.inputValue()).toBe(draft);
    resume.resolve();
    await shot('main');
    await l('thread').getByText('查看钉钉任务').click();
    const group=l('activity-rows .item').filter({hasText:'产品群'});
    await group.waitFor();
    expect(await l('activities').innerText()).not.toMatch(/发票导出|客户对账|cidPrivate|staff-owner/);
    expect(await l('titles').isVisible()).toBe(false);
    expect(await l('thread').innerText()).not.toMatch(/发票导出|客户对账|产品群/);
    expect(details).toEqual([]);expect(writes).toEqual([]);
    await shot('inbox');
    expect(await l('channel-filter').isVisible()).toBe(true);
    if(multi){
      expect(await l('channel-filter').inputValue()).toBe('dingtalk');
      await l('channel-filter').selectOption('telegram');
      await l('activity-rows').getByText('暂时不用处理').waitFor();
      expect(await l('activity-rows .item').count()).toBe(0);
      await l('channel-filter').selectOption('dingtalk');
      await group.waitFor();
      expect(await l('activity-rows .item').count()).toBe(2);
    }
    await group.click();
    await l('inspector').getByText(/只回传状态/).waitFor();
    expect(await l('inspector').innerText()).not.toMatch(/发票导出|客户对账/);
    expect(details.every(path=>path.endsWith('/overview'))).toBe(true);
    await l('inspector').getByRole('button',{name:'核对完整申请',exact:true}).click();
    await l('inspector-review').getByText(groupTask,{exact:true}).waitFor();
    expect(await l('inspector').innerText()).not.toContain(directTask);
    expect(await l('thread').innerText()).toContain('钉钉有 2 项待确认。');
    expect(await l('thread').innerText()).not.toMatch(/发票导出|客户对账|产品群/);
    await shot('review');
    await l('inspector-review').getByText('批准执行',{exact:true}).click();
    await l('facts').getByText(/执行中/).waitFor();
    expect(writes).toHaveLength(1);expect(writes[0]).toMatch(/\/approval$/);
    await l('inspector-back').click();
    expect(await l('channel-filter').inputValue()).toBe('dingtalk');
    await l('feed [data-close]').click();
    expect(await input.inputValue()).toBe(draft);
    expect(await l('thread').innerText()).not.toMatch(/发票导出|客户对账|产品群/);
    expect(await l('sidebar').textContent()).not.toMatch(/发票导出|客户对账|最近任务/);
    await writeFile(join(lab.dir,'release-invoice'),'ok');
    await vi.waitFor(()=>expect(posts.some(p=>p.chat&&p.text.includes('已完成'))).toBe(true),{timeout:5000});
    await l('activity').click();
    await l('activities').getByText(/全部历史/).click();
    await group.click();
    await l('inspector').getByText(/原渠道已受理回复/).waitFor();
    expect(details.some(path=>path.endsWith('/output'))).toBe(false);
    await l('inspector').getByText('查看 Agent 回复').click();
    await l('inspector').getByText('已生成发票导出样表。',{exact:true}).waitFor();
    expect(await l('inspector').innerText()).not.toContain(groupTask);
    expect(await l('inspector').innerText()).not.toContain(directTask);
    await shot('result');
    await l('inspector [data-close]').click();
    expect(await input.inputValue()).toBe(draft);
    expect(await l('thread').innerText()).not.toMatch(/发票导出|客户对账|产品群/);
    expect(await l('activities').textContent()).not.toMatch(/发票导出|客户对账/);
    expect(writes).toHaveLength(1);
    expect(faults).toEqual([]);
  }finally{resume.resolve();answer.resolve();await browser.close();await listener.close();await s.close();await lab.close();}
});

if(tool&&executablePath)it('Chromium: a delivery reminder can leave and rejoin attention without changing the receipt or sending again',async()=>{
  const {createRequire}=await import('node:module');
  const {listenRuntimeLoopback}=await import('../../apps/server/src/runtime/loopback.ts');
  const {chromium}=createRequire(join(tool,'proof.cjs'))('playwright-core');
  const {posts}=intercept(async()=>HttpResponse.json({processQueryKey:'unknown',invalidStaffIdList:['staff-owner']}));
  const lab=await setup(),s=await lab.start({intakeReceipt:false}),{push}=await s.connection();
  const listener=await listenRuntimeLoopback(s.runtime),browser=await chromium.launch({executablePath,headless:true,
    chromiumSandbox:true,args:['--no-proxy-server','--disable-background-networking','--disable-extensions']});
  try{
    await push(callback(0));
    const {id}=(await s.get('/origins?lane=attention')).items[0];
    await s.approve(id);await lab.release(0);await s.runtime.pump();
    await vi.waitFor(async()=>expect((await s.get('/'+id)).statusDelivery).toBe('review'),{timeout:5000});
    const context=await browser.newContext({serviceWorkers:'block',locale:'zh-CN',viewport:{width:1200,height:820}});
    const page=await context.newPage(),l=(key:string)=>page.locator('#chat-'+key);
    page.setDefaultTimeout(6000);
    const writes:string[]=[],errors:string[]=[];
    page.on('pageerror',(e:Error)=>errors.push(e.message));
    await context.route('**/*',(route:{request():{url():string;method():string};abort():Promise<void>;continue():Promise<void>})=>{
      const request=route.request(),url=new URL(request.url());
      if(url.origin!==listener.url)return route.abort();
      if(request.method()!=='GET')writes.push(url.pathname);
      if(url.pathname.endsWith('/output')||url.pathname===routes+'/'+id)errors.push('unexpected private read');
      return route.continue();
    });
    await page.goto(listener.url+'/chat');
    await l('token').fill(s.host.ownerToken);await l('connect button').click();
    await l('activity').getByText('待处理').waitFor({state:'attached'});
    await l('activity').click();
    const row=l('activity-rows .item').filter({hasText:id.slice(0,8)});
    await row.getByText('回传待核对').click();
    const action=(name:string)=>l('facts').getByRole('button',{name,exact:true});
    await action('收起提醒').waitFor();
    if(process.env.RUNDO_BROWSER_PROOFS)await page.screenshot({path:join(process.env.RUNDO_BROWSER_PROOFS,'delivery-reminder.png')});
    await action('收起提醒').click();
    await action('恢复提醒').waitFor();
    await l('inspector-back').click();
    await row.getByText(/回传未确认/).waitFor();
    expect(await row.getAttribute('data-state')).toBe('history');
    await row.click();
    await action('恢复提醒').click();
    await action('收起提醒').waitFor();
    await l('inspector-back').click();
    await row.getByText('回传待核对').waitFor();
    expect(await row.getAttribute('data-state')).toBe('attention');
    expect((await s.get('/'+id)).statusDelivery).toBe('review');
    expect(writes).toEqual(Array(2).fill(routes+'/'+id+'/delivery-reminder'));
    expect(posts).toHaveLength(1);expect(errors).toEqual([]);
  }finally{await browser.close();await listener.close();await s.close();await lab.close();}
});

it('answers status only from the authenticated DingTalk conversation even when a result POST is blocked',async()=>{
  const hold=Promise.withResolvers<void>();
  const {posts}=intercept(async post=>{
    if(post.text.includes('回复 0'))await hold.promise;
    return HttpResponse.json({processQueryKey:'accepted'});
  });
  const lab=await setup(),s=await lab.start({intakeReceipt:false});
  try{
    const {push}=await s.connection();
    await push(callback(0));await push(callback(1,true));
    await push(callback(2,true,{conversationId:'cidRelease=='}));
    await s.call('',{text:'other web request',messageId:randomUUID()});
    const dm=(await s.get('/origins?lane=attention')).items.find((r:{audience:string})=>r.audience==='direct');
    await s.approve(dm.id);await s.runtime.pump();await lab.release(0);
    await vi.waitFor(()=>expect(posts).toHaveLength(1));
    expect(posts[0].text).toContain('回复 0');
    const status=callback(3,true,{text:{content:'进度怎么样？'}});
    await push(status);await push(status);
    await push(callback(4,false,{text:{content:'/status'}}));
    await push(callback(5,true,{text:{content:'批准'}}));
    await vi.waitFor(()=>expect(posts).toHaveLength(4));
    expect(posts[1]).toMatchObject({chat:'cidTeam==',text:'当前会话有 1 项待批准。'});
    expect(posts[2]).toMatchObject({users:['staff-owner'],text:'当前会话没有待批准或进行中的任务。'});
    expect(posts[3].text).toContain('没有更改任何任务');
    expect(JSON.stringify(posts.slice(1))).not.toMatch(/web request|Burst|cidRelease|回复 0/);
    await push(callback(3,true,{text:{content:'changed to a request'}}),500);
    await push(callback(3,true,{conversationId:'cidRelease==',text:{content:'changed room'}}),500);
    expect((await s.get('/origins?lane=attention')).items).toHaveLength(2);
    expect(lab.db.prepare('SELECT count(*) AS n FROM runtime_tasks').get()?.n).toBe(4);
    expect((await s.get('/'+dm.id)).statusDelivery).toBe('reserved');
    expect((await s.call('/'+dm.id+'/send-status',{state:'succeeded'})).status).toBe(409);
    hold.resolve();
    await vi.waitFor(async()=>expect((await s.get('/'+dm.id)).statusDelivery).toBe('sent'));
    expect(posts).toHaveLength(4);
  }finally{hold.resolve();await s.close();await lab.close();}
});

it('pauses deliveries, fences a rebind and resumes only the original pending claim, never an ambiguous send',async()=>{
  const {posts}=intercept(async()=>HttpResponse.json({processQueryKey:'misleading',invalidStaffIdList:['staff-owner']}));
  const lab=await setup(),s=await lab.start({intakeReceipt:false});
  const pause=(value:boolean,revision:number)=>lab.db.prepare('INSERT OR REPLACE INTO runtime_operator_controls VALUES(?,?,?,0,?)')
    .run(s.host.owner.tenant,s.host.owner.actor,revision,JSON.stringify(value?['dingtalk']:[]));
  try{
    const {push}=await s.connection();
    await push(callback(0));
    const {id}=(await s.get('/origins?lane=attention')).items[0];
    await s.approve(id);await s.runtime.pump();
    pause(true,1);
    await push(callback(1));await lab.release(0);
    await vi.waitFor(async()=>expect((await s.get('/'+id)).task.state).toBe('succeeded'));
    expect((await s.get('/origins?lane=attention')).items).toHaveLength(0);
    expect(posts).toHaveLength(0);
    await s.close();
    pause(false,2);
    const rebound=await lab.start({staffId:'different-owner',intakeReceipt:false});
    try{
      await rebound.runtime.pump();
      expect((await rebound.get('/origins?lane=history')).items).toHaveLength(0);
      expect((await rebound.call('/'+id+'?view=origin')).status).toBe(404);
      expect((await rebound.call('/'+id+'/delivery-reminder',{source:'dingtalk',audience:'direct',hidden:true})).status).toBe(404);
    }finally{await rebound.close();}
    expect(posts).toHaveLength(0);
    const next=await lab.start({clientSecret:'rotated-synthetic-secret',intakeReceipt:false});
    try{
      await next.runtime.pump();
      await vi.waitFor(async()=>expect((await next.get('/'+id)).statusDelivery).toBe('review'));
      expect(posts).toHaveLength(1);
      expect(posts[0].users).toEqual(['staff-owner']);
      const path='/'+id+'/delivery-reminder',request={source:'dingtalk',audience:'direct',hidden:true};
      const feed=await next.get('/activity?lane=overview&source=all');
      expect(feed.groups[0].items).toMatchObject([{id,attention:'delivery',delivery:'review'}]);
      expect(feed.groups[2].items).toEqual([]);
      expect((await next.call(path,request,{origin:'https://foreign.invalid'})).status).toBe(403);
      expect((await next.call(path,{...request,audience:'group'})).status).toBe(409);
      expect((await next.call(path,{...request,text:'never send'})).status).toBe(400);
      expect((await next.call(path,request)).ok).toBe(true);
      expect((await next.get('/origins?lane=attention')).items).toEqual([]);
    }finally{await next.close();}
    const last=await lab.start();
    try{
      await last.runtime.pump();
      expect((await last.call('/'+id+'/send-status',{state:'succeeded'})).status).toBe(409);
      expect((await last.get('/origins?lane=attention')).items).toEqual([]);
      expect((await last.get('/origins?lane=history')).items).toMatchObject([{id,reminderHidden:true,delivery:'review'}]);
      expect((await last.call('/'+id+'/delivery-reminder',{source:'dingtalk',audience:'direct',hidden:false})).ok).toBe(true);
      expect((await last.get('/origins?lane=attention')).items).toMatchObject([{id,attention:'delivery'}]);
      expect((await last.get('/'+id+'/overview?view=origin')).delivery).toBe('review');
      expect(posts).toHaveLength(1);
    }finally{await last.close();}
  }finally{await s.close();await lab.close();}
});

it('returns a second result on the same provider while its first POST is pending and waits for its own intake',async()=>{
  const blockFirst=Promise.withResolvers<void>(),blockIntake=Promise.withResolvers<void>();
  const {posts}=intercept(async post=>{
    if(post.text.includes('回复 0'))await blockFirst.promise;
    if(post.chat&&post.text.includes('已接单'))await blockIntake.promise;
    return HttpResponse.json({processQueryKey:'ok'});
  });
  const lab=await setup(),s=await lab.start();
  try{
    const {push}=await s.connection();
    await push(callback(0));await push(callback(1,true));
    const work=(await s.get('/origins?lane=attention')).items;
    await s.runtime.pump();
    await vi.waitFor(()=>expect(posts).toHaveLength(2));
    for(const r of work)await s.approve(r.id);
    await s.runtime.pump();
    await lab.release(0);
    await vi.waitFor(()=>expect(posts.some(p=>p.text.includes('回复 0'))).toBe(true));
    await lab.release(1);
    const room=work.find((r:{audience:string})=>r.audience==='group');
    await vi.waitFor(async()=>expect((await s.get('/'+room.id)).task.state).toBe('succeeded'));
    expect(posts).toHaveLength(3);
    blockIntake.resolve();
    // Neither completion needs another pump, even though the first result is still blocked.
    await vi.waitFor(async()=>expect((await s.get('/'+room.id+'?view=origin')).origin.delivered).toBe('status'));
    expect(posts).toHaveLength(4);
    expect(posts[3].chat).toBe('cidTeam==');
    expect(posts[3].text).toContain('已完成');
    expect(posts[3].text).not.toContain('回复 1');
    blockFirst.resolve();
    await vi.waitFor(async()=>expect((await s.get('/origins?lane=history')).items.map((i:{delivered?:string})=>i.delivered).sort()).toEqual(['answer','status']));
  }finally{blockFirst.resolve();blockIntake.resolve();await s.close();await lab.close();}
});

it('runs a private answer and a scoped shortcut through the production PostgreSQL app and its ordered output queue',async()=>{
  const {createRequire}=await import('node:module');
  type Pg=RuntimePostgres&{exec(sql:string):Promise<unknown>;close():Promise<void>};
  const {PGlite}=createRequire(new URL('../../packages/db/package.json',import.meta.url))('@electric-sql/pglite') as {PGlite:new()=>Pg};
  const pg=new PGlite(),{posts}=intercept();
  const lab=await setup(pg);
  try{
    await pg.exec(postgresRuntimeMigration+postgresStatusDeliveryMigration);
    const s=await lab.start({intakeReceipt:false});
    try{
      const {push}=await s.connection();
      await push(callback(0));await push(callback(1,true));
      await push(callback(2,false,{text:{content:'/status'}}));
      await vi.waitFor(()=>expect(posts).toHaveLength(1));
      expect(posts[0].text).toContain('1 项待批准');
      const page=await s.get('/origins?lane=attention&source=dingtalk');
      expect(page.items).toHaveLength(2);
      const overview=await s.get('/activity?lane=overview&source=all');
      expect(overview.groups[0].items).toHaveLength(2);
      expect(JSON.stringify(overview)).not.toMatch(/Burst|cidTeam|cidPrivate|staff-owner|approvalId/);
      const dm=page.items.find((r:{audience:string})=>r.audience==='direct');
      await s.approve(dm.id);
      await s.runtime.pump();
      await lab.release(0);
      await vi.waitFor(async()=>expect((await s.get('/'+dm.id+'?view=origin')).origin.delivered).toBe('answer'),{timeout:6000});
      expect(posts).toHaveLength(2);
      expect(posts[1]).toMatchObject({users:['staff-owner'],text:expect.stringContaining('回复 0')});
      expect((await s.get('?view=chat')).items).toEqual([]);
      expect((await s.get('/origins?lane=history')).items.map((item:{id:string})=>item.id)).toEqual([dm.id]);
      await s.runtime.pump();
    }finally{await s.close();}
    const again=await lab.start({intakeReceipt:false});
    try{
      await again.runtime.pump();
      expect((await again.get('/origins?lane=history')).items[0]).toMatchObject({delivered:'answer'});
    }finally{await again.close();}
    expect(posts).toHaveLength(2);
  }finally{await lab.close();await pg.close();}
},20000);

it('reopens Stream with a fresh connection and deduplicates transport pushes by business message ID',async()=>{
  const {posts,logins}=intercept(),lab=await setup(),s=await lab.start({intakeReceipt:false});
  try{
    const {stream,push}=await s.connection();
    await push(callback(0));
    const duplication=JSON.parse(callback(0));
    duplication.headers.messageId='new-push-id';
    s.runtime.startChannels!();
    expect(logins).toHaveLength(1);
    stream.push(JSON.stringify({type:'SYSTEM',headers:{topic:'disconnect'},data:'{}'}));
    expect((await s.get('/origins')).dingTalkConnected).toBe(false);
    await vi.waitFor(()=>expect(TestStream.current).not.toBe(stream),{timeout:3000});
    const next=TestStream.current!;
    expect(logins).toHaveLength(2);
    next.push(JSON.stringify(duplication));
    await vi.waitFor(()=>expect(next.sent).toHaveLength(1));
    expect(JSON.parse(next.sent[0]!)).toMatchObject({code:200,headers:{messageId:'new-push-id'}});
    expect((await s.get('/origins')).dingTalkConnected).toBe(true);
    expect((await s.get('/origins?lane=attention')).items).toHaveLength(1);
    expect(posts).toHaveLength(0);
    await s.close();
    expect(next.readyState).toBe(3);
  }finally{await s.close();await lab.close();}
},7000);
