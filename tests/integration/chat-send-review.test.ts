import {fileURLToPath} from 'node:url';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {listenRuntimeLoopback} from '../../apps/server/src/runtime/loopback.ts';
import {directoryLab,routes} from '../helpers/runtime-proof/directory.ts';

it('offers a send review only for a fresh exact owner receipt and never approves on POST /tasks',async()=>{
  const lab=await directoryLab(),s=await lab.start({...lab.config,memories:true});
  try{
    const target=(await s.get('')).sendTarget;
    expect(target).toEqual({label:'First ACP',workspace:'lab',id:expect.any(String)});
    const reviewScope=target.id;
    const fresh=()=>({text:'synthetic',messageId:randomUUID(),reviewScope});
    const init=fresh();
    const make=async(value:object)=>{
      const r=await s.call('',value);
      expect(r.ok).toBe(true);
      const data=await r.json();
      expect(data.task.approval.state).toBe('pending');
      expect(data.task).not.toHaveProperty('text');
      return data;
    };
    expect((await s.call('',fresh(),{origin:'https://example.invalid'})).status).toBe(403);
    expect(await (await s.call('',undefined,{origin:'https://example.invalid'})).json()).not.toHaveProperty('sendTarget');
    expect(await make(init)).toMatchObject({duplicate:false,sendReview:{scope:reviewScope,messageId:init.messageId}});
    expect(await make(init)).not.toHaveProperty('sendReview');
    expect(await make({...fresh(),reviewScope:randomUUID()})).not.toHaveProperty('sendReview');
    expect(await make({messageId:randomUUID(),text:'synthetic'})).not.toHaveProperty('sendReview');
    const {id,revision}=(await s.get('/features')).operatorSettings.agentDirectory.items[0];
    expect(await make({...fresh(),agentChoice:{id,revision}})).not.toHaveProperty('sendReview');
    const catalog=await (await s.call('/acp-options',{})).json();
    expect(await make({...fresh(),acpChoice:{catalogId:catalog.catalogId,model:{configId:'engine',value:'fixture/b'}}})).not.toHaveProperty('sendReview');
    expect((await s.call('/memories',{body:'extra workspace guidance'})).status).toBe(201);
    expect(await s.get('')).not.toHaveProperty('sendTarget');
    const revised=await make(fresh());
    expect(revised).not.toHaveProperty('sendReview');
    expect((await s.get('/'+revised.task.id)).task.promptReview.text).toContain('extra workspace guidance');
    await s.runtime.pump();
    expect((await lab.primary()).filter(f=>f.method==='session/prompt')).toEqual([]);
    expect(await lab.other()).toEqual([]);
  }finally{await s.close();await lab.close();}
});
it('does not transfer an opt-in across runtime restarts or accept it as approval',async()=>{
  const lab=await directoryLab(),a=await lab.start();
  const reviewScope=(await a.get('')).sendTarget.id;
  await a.close();
  const b=await lab.start();
  try{
    expect((await b.get('')).sendTarget.id).not.toBe(reviewScope);
    const res=await (await b.call('',{text:'synthetic',messageId:randomUUID(),reviewScope})).json();
    expect(res).not.toHaveProperty('sendReview');
    expect((await b.call('/'+res.task.id+'/approval',{reviewScope,decision:'approve'})).status).toBe(400);
    expect((await b.get('/'+res.task.id)).task.approval.state).toBe('pending');
  }finally{await b.close();await lab.close();}
});

const tool=process.env.RUNDO_BROWSER_TOOL,executablePath=process.env.RUNDO_BROWSER_EXECUTABLE;
if(tool&&executablePath)it('Chromium: intentional send is immediate, scoped to one conversation and approved by the original digest',async()=>{
  const lab=await directoryLab(),s=await lab.start({...lab.config,memories:true});
  const listener=await listenRuntimeLoopback(s.runtime);
  const {chromium}=createRequire(join(tool,'proof.cjs'))('playwright-core');
  const browser=await chromium.launch({executablePath,chromiumSandbox:true,headless:true,args:['--disable-background-networking','--no-proxy-server']});
  let release=()=>{};
  const hold=new Promise<void>(resolve=>{release=resolve;});
  try{
    const context=await browser.newContext({viewport:{width:1280,height:800},serviceWorkers:'block',locale:'zh-CN'});
    const page=await context.newPage(),faults:string[]=[],approvals:{decision:string;actionDigest:string;approvalId:string}[]=[];
    const l=(sel:string)=>page.locator(sel);
    const capture=async(name:string)=>{
      if(process.env.RUNDO_BROWSER_PROOFS)await page.screenshot({path:join(process.env.RUNDO_BROWSER_PROOFS,name+'.png')});
    };
    page.on('pageerror',(err:Error)=>faults.push(err.message));
    page.setDefaultTimeout(5500);
    await page.route('**'+routes,async(route:{request():{method():string};continue():Promise<void>})=>{
      if(route.request().method()==='POST')await hold;
      await route.continue();
    });
    page.on('request',(r:{url():string;method():string;postDataJSON():typeof approvals[number]})=>{
      if(r.method()==='POST'&&r.url().endsWith('/approval'))approvals.push(r.postDataJSON());
    });
    await page.goto(listener.url+'/chat#rundo-dev='+s.devBrowser.issue());
    const input=l('#chat-message'),mode=l('#chat-mode'),current=l('#chat-current');
    await mode.waitFor();
    expect(await mode.textContent()).toContain('请求审批');
    await input.fill('一条待发送的草稿');
    await mode.click();
    expect(await l('#chat-permissions-scope').textContent()).toBe('First ACP · lab');
    await l('#chat-mode-more').click();
    expect(await l('#chat-permissions-details').isVisible()).toBe(true);
    await page.keyboard.press('Escape');
    expect(await mode.evaluate((el:Element)=>el===document.activeElement)).toBe(true);
    await l('#chat-executor').click();
    await l('#chat-executor-pill').waitFor();
    // Wait for discovery, otherwise the scope depends on whether the ACP
    // menu arrived between opening the popup and clicking back into the draft.
    await expect.poll(()=>l('#chat-executor-name').textContent()).toContain('Worker A');
    await capture('executor');
    await input.click();
    expect(await l('#chat-executor-pill').isVisible()).toBe(false);
    expect(await input.inputValue()).toBe('一条待发送的草稿');
    await mode.click();
    expect(await l('#chat-permissions-scope').textContent()).toBe('First ACP · Worker A · light · lab');
    await capture('permissions');
    await l('#chat-approve-on-send').click();
    await l('#chat-executor').click();await page.keyboard.press('Escape');
    expect(await mode.textContent()).toContain('帮我审批');
    await input.fill('synthetic');await input.press('Enter');
    await l('#chat-outgoing').getByText('synthetic').waitFor();
    expect(approvals).toEqual([]);expect((await lab.primary()).filter(f=>f.method==='session/prompt')).toEqual([]);
    await capture('sending');
    release();
    await current.getByText('fixture selection accepted',{exact:true}).waitFor();
    expect(approvals).toHaveLength(1);
    const gate=lab.db.prepare("SELECT id,action_digest AS digest FROM runtime_approvals WHERE state='approved'").get()!;
    expect(approvals[0]).toEqual({decision:'approve',approvalId:gate.id,actionDigest:gate.digest});
    await capture('direct-reply');
    await input.fill('synthetic');await l('#chat-send').click();
    await page.getByText('fixture selection accepted',{exact:true}).nth(1).waitFor();
    expect(approvals).toHaveLength(2);
    expect((await lab.primary()).filter(it=>it.method==='session/prompt')).toHaveLength(2);
    expect((await lab.other())).toEqual([]);
    // Inspecting an earlier turn must not replace the main timeline. The
    // draft belongs to the primary composer, the grant does not survive.
    await input.fill('/status');await input.press('Enter');
    await l('#chat-thread .local-reply').waitFor();
    await input.fill('下一条草稿');
    await l('#chat-thread .open-prior').click();
    await l('#chat-inspector').getByText('执行已完成',{exact:false}).first().waitFor();
    expect(await l('#chat-thread .exchange').count()).toBe(3);
    expect(await l('#chat-home').isVisible()).toBe(false);
    expect(await l('#chat-target').isVisible()).toBe(false);
    expect(await mode.textContent()).toContain('帮我审批');
    expect(await mode.getAttribute('title')).toContain('启动前确认');
    expect(await input.inputValue()).toBe('下一条草稿');
    await l('#chat-inspector [data-close]').click();
    await l('#chat-thread .local-reply').waitFor();
    expect(await l('#chat-thread .exchange').count()).toBe(3);
    expect(await input.inputValue()).toBe('下一条草稿');
    expect(await mode.textContent()).toContain('帮我审批');
    expect(await mode.getAttribute('title')).toContain('启动前确认');
    await l('#chat-thread .open-prior').click();
    await input.press('Enter');
    await current.getByText('批准执行',{exact:true}).waitFor();
    expect(await l('#chat-home').isVisible()).toBe(false);
    expect(await l('#chat-thread .exchange').count()).toBe(4);
    expect(await current.locator('.approval pre').textContent()).toBe('下一条草稿');
    expect(approvals).toHaveLength(2);
    expect((await lab.primary()).filter(it=>it.method==='session/prompt')).toHaveLength(2);
    await l('#chat-new').click();
    expect(await l('#chat-thread .exchange').count()).toBe(0);
    expect(await mode.textContent()).toContain('帮我审批');
    expect(await mode.getAttribute('title')).toContain('启动前确认');
    await mode.click();await l('#chat-approve-on-send').click();
    await input.fill('synthetic');
    await page.evaluate(()=>document.querySelector<HTMLFormElement>('#chat-form')!.requestSubmit(document.querySelector<HTMLButtonElement>('#chat-send')!));
    await current.getByText('批准执行',{exact:true}).waitFor();
    expect(approvals).toHaveLength(2);
    expect(await mode.textContent()).toContain('帮我审批');
    expect(await mode.getAttribute('title')).toContain('启动前确认');
    await mode.click();await l('#chat-approve-on-send').click();await page.reload();
    await mode.waitFor();expect(await mode.textContent()).toContain('帮我审批');
    expect(await mode.getAttribute('title')).toContain('启动前确认');
    await mode.click();await l('#chat-approve-on-send').click();
    await input.fill('synthetic');
    expect((await s.call('/memories',{body:'inserted while composing'})).ok).toBe(true);
    await input.press('Enter');
    await current.getByText('批准执行',{exact:true}).waitFor();
    expect(await current.locator('.approval pre').textContent()).toContain('inserted while composing');
    expect(approvals).toHaveLength(2);
    expect(faults).toEqual([]);
  }finally{release();await browser.close();await listener.close();await s.close();await lab.close();}
},30000);

if(tool&&executablePath)it.each(['new-http-401','prompt-auth-error'] as const)(
  'Chromium: %s never labels an uncertain delivery as safe to resend',async scenario=>{
    const lab=await directoryLab(),log=join(lab.dir,'methods');
    const peer=fileURLToPath(new URL('../helpers/acp-authenticated-session-peer.mjs',import.meta.url));
    const s=await lab.start({...lab.config,additionalAgents:undefined,agent:{...lab.config.agent,args:[peer,scenario,log]}});
    const listener=await listenRuntimeLoopback(s.runtime);
    const {chromium}=createRequire(join(tool,'proof.cjs'))('playwright-core');
    const browser=await chromium.launch({executablePath,chromiumSandbox:true,headless:true,args:['--disable-background-networking','--no-proxy-server']});
    try{
      const context=await browser.newContext({viewport:{width:390,height:820},colorScheme:'dark',locale:'zh-CN',serviceWorkers:'block'});
      const page=await context.newPage(),faults:string[]=[];
      page.on('pageerror',(e:Error)=>faults.push(e.message));
      page.setDefaultTimeout(7500);
      const l=(sel:string)=>page.locator(sel);
      await page.goto(listener.url+'/chat#rundo-dev='+s.devBrowser.issue());
      const input=l('#chat-message'),current=l('#chat-current');
      const restore=current.getByText('带回输入框',{exact:true}),check=current.getByText('检查连接',{exact:true});
      await l('#chat-mode').click();
      if(process.env.RUNDO_BROWSER_PROOFS&&scenario==='new-http-401')
        await page.screenshot({path:join(process.env.RUNDO_BROWSER_PROOFS,'permissions-narrow.png')});
      await l('#chat-approve-on-send').click();
      const prompt='请帮我整理一份本周计划';
      await input.fill(prompt);await input.press('Enter');
      const lost=scenario==='prompt-auth-error';
      await current.getByText(lost?/未能确认发送或执行结果/:/消息未发出。.*未能建立会话/).waitFor();
      expect(await current.textContent()).not.toMatch(/已交给执行端|private|401|要求登录/);
      expect(await current.getByText('批准执行').count()).toBe(0);
      if(process.env.RUNDO_BROWSER_PROOFS)
        await page.screenshot({path:join(process.env.RUNDO_BROWSER_PROOFS,(lost?'receipt-unknown':'not-sent')+'.png')});
      expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
      if(lost){
        expect(await restore.count()).toBe(0);expect(await check.count()).toBe(0);
      }else{
        await check.click();await current.getByText(/握手与认证已确认/).waitFor();
        await input.fill('其他草稿');await restore.click();
        expect(await input.inputValue()).toBe('其他草稿');
        await input.fill('');await restore.click();
        expect(await input.inputValue()).toBe(prompt);
        expect(await l('#chat-mode').textContent()).toContain('帮我审批');
        expect(await l('#chat-mode').getAttribute('title')).toContain('启动前确认');
      }
      expect((await readFile(log,'utf8')).split('\n').filter(m=>m==='session/prompt')).toHaveLength(Number(lost));
      expect(lab.db.prepare('SELECT count(*) AS n FROM runtime_tasks').get()).toEqual({n:1});
      expect(lab.db.prepare('SELECT spent FROM runtime_local_prompts').get()).toEqual({spent:Number(lost)});
      expect(faults).toEqual([]);
    }finally{await browser.close();await listener.close();await s.close();await lab.close();}
  },20_000);
