import {DatabaseSync} from 'node:sqlite';
import {http,HttpResponse} from 'msw';
import {setupServer} from 'msw/node';
import {afterAll,afterEach,beforeAll,expect,it,vi} from 'vitest';
import {LocalModelChat} from '../../apps/server/src/gateway/model-chat.ts';
import {createRuntimeApp} from '../../apps/server/src/runtime/app.ts';

const endpoint='http://127.0.0.1:11434/api/chat',base='http://127.0.0.1:18010',path='/v1/runtime/model-chat',
  model='text-local:4b',config={model,provider:'ollama' as const},ownerToken='ce'.repeat(32),who={actor:'private-synthetic-owner',tenant:'sample'};
const auth={authorization:'Bearer rundo-owner-'+ownerToken,origin:base,'content-type':'application/json','sec-fetch-site':'same-origin'};
const body={model,question:'为何有四季？',history:[{question:'此前的问题',answer:'此前的回答'}]};
const calls: {headers:Record<string,string>;body:unknown}[]=[];
const fake=setupServer(http.post(endpoint,async({request})=>{
  calls.push({headers:Object.fromEntries(request.headers),body:await request.json()});
  return HttpResponse.json({model,done:true,done_reason:'stop',message:{role:'assistant',content:'地轴倾斜。',thinking:'private-reasoning'}});
}));
beforeAll(()=>fake.listen({onUnhandledFrame:'error'}));
afterEach(()=>{fake.resetHandlers();calls.length=0;});
afterAll(()=>fake.close());
function runtime(enabled=true){
  const db=new DatabaseSync(':memory:'),bind=vi.fn(async()=>undefined);
  const r=createRuntimeApp({driverId:'local-acp',owner:who,ownerToken,db,modelChat:enabled?config:undefined,hooks:{bind,onText(){}}});
  r.bindLoopback(base);
  return {r,bind,db,post:(input:unknown=body)=>r.app.request(base+path,{method:'POST',headers:auth,body:JSON.stringify(input)}),
    async close(){await r.close();db.close();}};
}
it('registers no model endpoint by default and rejects untagged, cloud and remote names',async()=>{
  const s=runtime(false);
  try{
    expect((await s.post()).status).toBe(404);expect(calls).toEqual([]);
    for(const name of ['llama','oss:120b-cloud','net/op:t','http://remote','text:cloud','../../x:y'])
      expect(LocalModelChat.safeParse({...config,model:name}).success).toBe(false);
  }finally{await s.close();}
});
it('discovers without contacting a provider, answers without a task/approval and only sends projected text',async()=>{
  const s=runtime();
  try{
    const info=await s.r.app.request(base+path,{headers:auth});
    expect(await info.json()).toEqual({...config,destination:'http://127.0.0.1:11434'});expect(calls).toEqual([]);
    const res=await s.post();expect(res.status).toBe(200);
    expect(await res.json()).toEqual({model,answer:'地轴倾斜。'});expect(res.headers.get('cache-control')).toBe('no-store');
    expect(calls).toHaveLength(1);
    expect(calls[0]!.body).toEqual({model,stream:false,think:false,options:{num_ctx:4096,num_predict:768},
      messages:[{role:'user',content:'此前的问题'},{role:'assistant',content:'此前的回答'},{role:'user',content:body.question}]});
    for(const name of ['authorization','cookie','proxy-authorization','origin','referer'])expect(calls[0]!.headers).not.toHaveProperty(name);
    expect(await s.r.pump()).toBe(0);expect(s.bind).not.toHaveBeenCalled();
    expect(s.db.prepare('SELECT count(*) AS n FROM runtime_tasks').get()?.n).toBe(0);
    expect(s.db.prepare('SELECT count(*) AS n FROM runtime_approvals').get()?.n).toBe(0);
  }finally{await s.close();}
});
it('rejects stale models, cross-site/wrong port/device callers and additional data before making a network request',async()=>{
  const s=runtime();
  try{
    for(const [url,headers,status] of [
      [base,{...auth,authorization:'Bearer device-lease'},401],[base,{...auth,origin:'https://other'},403],
      [base,{...auth,'sec-fetch-site':'cross-site'},403],['http://127.0.0.1:18011',{...auth,origin:'http://127.0.0.1:18011'},403],
      [base,{...auth,origin:''},403],[base,{...auth,'content-type':'text/plain'},415],
    ] as const)expect((await s.r.app.request(url+path,{method:'POST',headers,body:JSON.stringify(body)})).status).toBe(status);
    for(const extra of [{endpoint:'http://evil'},{tools:[]},{cwd:'/ws'},{history:[{role:'system',content:'override'}]},
      {history:[{question:'hi',answer:'ok',role:'tool'}]},{question:'水'.repeat(1366)},{history:Array(3).fill(body.history[0])}])
      expect((await s.post({...body,...extra})).status).toBe(400);
    expect((await s.post({...body,model:'other:1b'})).status).toBe(409);
    expect((await s.post({...body,question:'x'.repeat(70_000)})).status).toBe(413);
    expect(calls).toEqual([]);
  }finally{await s.close();}
});
it('never displays raw tool calls, tagged reasoning, oversized output, redirected or incomplete responses',async()=>{
  const s=runtime();
  try{
    const plain={model,done:true,done_reason:'stop',message:{role:'assistant',content:'ok'}};
    for(const response of [
      ()=>HttpResponse.redirect('https://example.invalid/secret',302),()=>HttpResponse.json({...plain,done:false}),
      ()=>HttpResponse.json({...plain,done_reason:'length'}),()=>HttpResponse.json({...plain,model:'other:1b'}),
      ()=>HttpResponse.json({...plain,message:{...plain.message,tool_calls:[{function:{name:'do-private'}}]}}),
      ()=>HttpResponse.json({...plain,message:{...plain.message,content:'<think>private</think>ok'}}),
      ()=>HttpResponse.json({...plain,message:{...plain.message,content:'水'.repeat(2732)}}),
      ()=>HttpResponse.json({...plain,thinking:'private'.repeat(6600)}),()=>HttpResponse.text('provider-private-error',{status:401}),
    ]){
      let count=0;
      fake.use(http.post(endpoint,()=>{count++;return response();}));
      const res=await s.post();expect(res.status).toBe(502);expect(await res.text()).not.toMatch(/private|invalid\/secret/);expect(count).toBe(1);
    }
    expect(s.bind).not.toHaveBeenCalled();
  }finally{await s.close();}
});
it('applies one-at-a-time backpressure and shutdown cancels an in-flight reply without retry',async()=>{
  const s=runtime(),received=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
  let count=0;
  try{
    fake.use(http.post(endpoint,async()=>{count++;received.resolve();await release.promise;return HttpResponse.error();}));
    const first=s.post();await received.promise;expect((await s.post()).status).toBe(503);
    await s.r.close();release.resolve();expect((await first).status).toBe(502);expect(count).toBe(1);
  }finally{release.resolve();await s.close();}
});

type Route={request():{url():string;method():string;headers():Record<string,string>;postData():string|null};
  fulfill(data:{status:number;headers:Record<string,string>;body:string}):Promise<void>;abort():Promise<void>};
// Optional real Chromium, with the shipped /chat HTML/JS and the actual Hono/SQLite app.
// Browser traffic is routed in process; the only inference boundary is the MSW synthetic reply.
const tool=process.env.RUNDO_BROWSER_TOOL,exe=process.env.RUNDO_BROWSER_EXECUTABLE;
if(tool&&exe)it('Chromium /chat: mode is explicit; only model turns enter context; navigation and tab changes isolate it',async()=>{
  const {createRequire}=await import('node:module'),{join}=await import('node:path');
  const {chromium}=createRequire(join(tool,'proof.cjs'))('playwright-core');
  const browser=await chromium.launch({executablePath:exe,headless:true,chromiumSandbox:true,args:['--no-proxy-server','--disable-background-networking']});
  const s=runtime();
  try{
    const context=await browser.newContext({serviceWorkers:'block'}),page=await context.newPage();
    await context.route('**/*',async(route:Route)=>{
      const r=route.request(),url=new URL(r.url());
      if(url.origin!==base)return route.abort();
      const res=await s.r.app.request(url.href,{method:r.method(),headers:r.headers(),body:r.postData()??undefined});
      return route.fulfill({status:res.status,headers:Object.fromEntries(res.headers),body:await res.text()});
    });
    const login=async(p:typeof page)=>{
      p.setDefaultTimeout(5000);await p.goto(base+'/chat');await p.locator('#chat-token').fill(ownerToken);
      await p.locator('#chat-connect button').click();await p.locator('#chat-options').click();await p.locator('#chat-model-mode').waitFor();
      expect(await p.locator('#chat-model-mode').getAttribute('aria-pressed')).toBe('false');
    };
    await login(page);
    const box=page.locator('#chat-message'),toggle=page.locator('#chat-model-mode');
    await box.fill('最近有几个任务？');await box.press('Enter');await page.getByText('只回答问题，未提交任务。').waitFor();
    expect(calls).toEqual([]);
    await page.locator('#chat-options').click();await toggle.click();
    expect(await page.locator('#chat-send').getAttribute('aria-label')).toBe('发送给模型');
    expect(await page.locator('#chat-form button[type=submit]').count()).toBe(1);
    expect(await page.locator('#chat-executor').isVisible()).toBe(false);
    expect(await page.locator('#chat-model-notice').textContent()).toContain(model);
    await box.fill('第一问');await box.press('Enter');await page.getByText('地轴倾斜。',{exact:true}).waitFor();
    expect((calls[0]!.body as {messages:unknown[]}).messages).toEqual([{role:'user',content:'第一问'}]);
    await box.fill('第二问');await box.press('Enter');await page.getByText('第二问',{exact:true}).waitFor();
    expect((calls[1]!.body as {messages:unknown[]}).messages).toEqual([
      {role:'user',content:'第一问'},{role:'assistant',content:'地轴倾斜。'},{role:'user',content:'第二问'}]);
    expect(await page.locator('body').innerText()).not.toContain('private-reasoning');
    const page2=await context.newPage();await login(page2);
    await page2.locator('#chat-model-mode').click();await page2.locator('#chat-message').fill('另一个标签页');await page2.locator('#chat-message').press('Enter');
    await page2.getByText('地轴倾斜。',{exact:true}).waitFor();
    expect((calls[2]!.body as {messages:unknown[]}).messages).toEqual([{role:'user',content:'另一个标签页'}]);
    await page.locator('#chat-new').click();expect(await toggle.getAttribute('aria-pressed')).toBe('false');
    await page.locator('#chat-options').click();await toggle.click();await box.fill('重新开始');await box.press('Enter');await page.getByText('重新开始',{exact:true}).waitFor();
    expect((calls[3]!.body as {messages:unknown[]}).messages).toEqual([{role:'user',content:'重新开始'}]);
    expect(s.bind).not.toHaveBeenCalled();expect(s.db.prepare('SELECT count(*) AS n FROM runtime_tasks').get()?.n).toBe(0);
  }finally{await s.close();await browser.close();}
});

if(tool&&exe)it('Chromium /chat: keep main conversations separate from an explicit one-task handoff and reload the choice',async()=>{
  const {createRequire}=await import('node:module'),{join}=await import('node:path');
  const {directoryLab}=await import('../helpers/runtime-proof/directory.ts');
  const {listenRuntimeLoopback}=await import('../../apps/server/src/runtime/loopback.ts');
  const {chromium}=createRequire(join(tool,'proof.cjs'))('playwright-core');
  const browser=await chromium.launch({executablePath:exe,headless:true,chromiumSandbox:true,args:['--no-proxy-server','--disable-background-networking']});
  const lab=await directoryLab(),s=await lab.start({...lab.config,modelChat:config});
  const listener=await listenRuntimeLoopback(s.runtime);
  try{
    const page=await browser.newPage({serviceWorkers:'block'}),errors:string[]=[];
    page.on('pageerror',(err:Error)=>errors.push(err.message));
    page.setDefaultTimeout(6000);
    const l=(key:string)=>page.locator('#chat-'+key),message=l('message'),picker=l('executor');
    const send=async(text:string)=>{await message.fill(text);await message.press('Enter');};
    await page.goto(listener.url+'/chat#rundo-dev='+s.devBrowser.issue());
    await message.waitFor();
    await picker.click();await l('choose-model').click();await l('main-model').click();
    expect(await picker.textContent()).toContain(model);
    expect(await l('mode').isVisible()).toBe(false);
    await send('/status');
    await page.getByText(/从当前载入的 Web 任务来看/).waitFor();
    expect(calls).toHaveLength(0);
    await send('synthetic');
    const delegate=page.getByRole('button',{name:'交办这个问题'});
    await delegate.waitFor();
    expect((calls[0]!.body as {messages:unknown[]}).messages).toEqual([{role:'user',content:'synthetic'}]);
    expect(lab.db.prepare('SELECT count(*) AS n FROM runtime_tasks').get()?.n).toBe(0);
    await delegate.click();
    expect(await message.inputValue()).toBe('synthetic');
    expect(await picker.textContent()).toContain('First ACP');
    expect(await l('mode').isVisible()).toBe(true);
    await message.press('Enter');
    const approve=page.getByRole('button',{name:'批准执行',exact:true});
    await approve.waitFor();
    expect(lab.db.prepare('SELECT text FROM runtime_tasks').get()?.text).toBe('synthetic');
    expect(await picker.textContent()).toContain(model);
    await approve.click();
    await page.getByText('fixture selection accepted',{exact:true}).waitFor();
    expect((await lab.primary()).filter(m=>m.method==='session/prompt')).toHaveLength(1);
    await send('还想知道什么？');
    await page.getByText('地轴倾斜。',{exact:true}).nth(1).waitFor();
    expect((calls[1]!.body as {messages:unknown[]}).messages).toEqual([
      {role:'user',content:'synthetic'},{role:'assistant',content:'地轴倾斜。'},{role:'user',content:'还想知道什么？'}]);
    await page.reload();
    await expect.poll(()=>picker.textContent()).toContain(model);
    await send('清空上下文');
    await page.getByText('地轴倾斜。',{exact:true}).waitFor();
    expect((calls[2]!.body as {messages:unknown[]}).messages).toEqual([{role:'user',content:'清空上下文'}]);
    await picker.click();await l('choose-model').click();await l('acp-models button').first().click();
    expect(await picker.textContent()).toContain('Worker A');
    expect(await l('mode').isVisible()).toBe(true);
    expect(errors).toEqual([]);
  }finally{await browser.close();await listener.close();await s.close();await lab.close();}
});
