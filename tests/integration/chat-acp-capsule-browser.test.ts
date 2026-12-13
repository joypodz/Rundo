import {createRequire} from 'node:module';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {mkdtemp,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {initLocalToken} from '../../packages/protocol/src/local/token.ts';
import {enrollLocalRuntime} from '../../apps/server/src/runtime/local-enrollment.ts';
import {expect,it,vi} from 'vitest';
import {createRuntimeApp} from '../../apps/server/src/runtime/app.ts';
import {runtimeChatSurface as surface} from '../../apps/web/src/chat/assets.ts';

const tool=process.env.RUNDO_BROWSER_TOOL,executablePath=process.env.RUNDO_BROWSER_EXECUTABLE;
const base='/v1/runtime/tasks',origin='http://127.0.0.1:19872';
const model={configId:'engine',value:'fixture/a'},effort={configId:'depth',value:'light'};
const prompt='synthetic',token='ef'.repeat(32);
async function fixture(){
  const cwd=await realpath(await mkdtemp(join(tmpdir(),'rundo-acp-browser-'))),log=join(cwd,'frames.jsonl'),directory=join(cwd,'private');
  const db=new DatabaseSync(':memory:');
  try{
    await initLocalToken(directory);
    const host=await enrollLocalRuntime({directory,owner:'owner',tenant:'fixture',port:0,agent:{
      workspace:'browser',root:cwd,label:'Fixture ACP',executable:await realpath(process.execPath),
      args:[fileURLToPath(new URL('../helpers/acp-v2-selection-peer.mjs',import.meta.url)),'api-browser-flow',log]}});
    const runtime=createRuntimeApp({db,ownerToken:host.ownerToken,owner:host.owner,driverId:'local-acp',
      acpOptionSource:host.acpOptionSource,localExecutionAvailable:host.localExecutionAvailable,agentReadiness:host.agentReadiness,
      hooks:{selectedEnrollment:host.selectedEnrollment,bind:host.bind,onText(){},reconcileResult:host.reconcileResult}});
    return {...runtime,token:host.ownerToken,releaseReply:()=>writeFile(log+'.release',''),
      async frames(){return (await readFile(log,'utf8').catch(()=>'')).split('\n').filter(Boolean).map(row=>JSON.parse(row));},
      async close(){try{await runtime.close();}finally{host.close();db.close();await rm(cwd,{recursive:true,force:true});}}};
  }catch(error){db.close();await rm(cwd,{recursive:true,force:true});throw error;}
}
it('ships the public chat shell without leaking a catalogue or enabling a probe on an unconfigured runtime',async()=>{
  const db=new DatabaseSync(':memory:'),bind=vi.fn(async()=>undefined);
  const s=createRuntimeApp({db,owner:{tenant:'fixture',actor:'owner'},ownerToken:token,driverId:'local-acp',hooks:{bind,onText(){}}});
  try{
    const shell=await s.app.request('/chat'),html=await shell.text();
    expect(shell.status).toBe(200);expect(shell.headers.get('content-security-policy')).toContain("script-src 'self'");
    expect(html).toContain('id="chat-acp"');expect(html).not.toContain(model.value);
    const headers={authorization:'Bearer rundo-owner-'+token};
    expect((await (await s.app.request(base+'/features',{headers})).json()).operatorSettings.acpModelSelection).not.toBe(true);
    expect((await s.app.request(base+'/acp-options',{method:'POST',headers,body:'{}'})).status).toBe(404);
    expect(bind).not.toHaveBeenCalled();
  }finally{await s.close();db.close();}
});
type Route={request():{url():string;method():string;headers():Record<string,string>;postData():string|null;postDataJSON():Record<string,unknown>};
  fulfill(data:{status:number;headers:Record<string,string>;body:string}):Promise<void>;abort():Promise<void>};

// The default suite does not install a browser. When explicitly supplied this runs the shipped /chat UI
// against the real Hono composition, SQLite ledger and a synthetic ACP stdio process (no real account).
if(tool&&executablePath)it('Chromium: explicit discovery → pinned draft → lost response/retry → immutable manual approval',async()=>{
  const {chromium}=createRequire(join(tool!,'proof.cjs'))('playwright-core');
  const browser=await chromium.launch({executablePath,chromiumSandbox:true,headless:true,
    args:['--no-proxy-server','--disable-background-networking']});
  const s=await fixture();
  try{
    const context=await browser.newContext({serviceWorkers:'block'}),page=await context.newPage();
    let taskId='',approvals=0,outputReads=0,probes=0,drop=true,holdProbe=false,release:(()=>void)|undefined;
    const submissions:Record<string,unknown>[]=[];
    const pageErrors:string[]=[];page.on('pageerror',(err:Error)=>pageErrors.push(err.message));
    await context.route('**/*',async(route:Route)=>{
      const req=route.request(),url=new URL(req.url()),path=url.pathname;
      if(url.origin!==origin)return route.abort();
      if(path===base+'/acp-options'){
        expect(req.method()).toBe('POST');expect(req.postDataJSON()).toMatchObject({forRevision:expect.stringMatching(/^[a-f0-9]{64}$/)});probes++;
        if(holdProbe)await new Promise<void>(r=>{release=r;});
      }
      if(path===base&&req.method()==='POST')submissions.push(req.postDataJSON());
      if(path.endsWith('/output'))outputReads++;
      const res=await s.app.request(req.url(),{method:req.method(),headers:req.headers(),body:req.postData()??undefined});
      if(path===base&&req.method()==='POST'&&drop){
        // Deliver to the real route (including the DB write), then lose only the browser's reply.
        expect(res.status).toBe(201);taskId=String((await res.json()).task.id);drop=false;return route.abort();
      }
      if(path.endsWith('/approval')&&req.method()==='POST'&&res.ok)approvals++;
      return route.fulfill({status:res.status,headers:Object.fromEntries(res.headers),body:await res.text()});
    });
    page.setDefaultTimeout(5000);await page.goto(origin+'/chat');
    await page.locator('#chat-token').fill(s.token);await page.locator('#chat-connect button').click();
    const menu=page.locator('#chat-executor'),probe=page.locator('#chat-acp-probe');
    expect(probes).toBe(0);expect(await s.frames()).toEqual([]);
    await menu.click();await page.locator('#chat-choose-model').click();await page.locator('#chat-acp-models button').first().waitFor();
    expect(await page.locator('#chat-acp-models button').allTextContents()).toEqual(['Worker A','Worker B']);
    expect(await page.locator('#chat-acp-efforts').isVisible()).toBe(false);
    await page.locator('#chat-acp-models button').first().click();
    const effortSlider=page.getByRole('slider',{name:'推理程度'});
    expect(await effortSlider.getAttribute('aria-valuetext')).toBe('light');
    await effortSlider.press('End');
    expect(await effortSlider.getAttribute('aria-valuetext')).toBe('regular');
    await effortSlider.press('Home');
    await page.keyboard.press('Escape');
    expect(await menu.textContent()).toContain('light');
    await page.locator('#chat-message').fill(prompt);await page.locator('#chat-send').click();
    await page.getByText(/未收到接单确认/).waitFor();
    const retry=page.getByRole('button',{name:'重试委派',exact:true});
    await retry.waitFor();
    expect(await retry.isEnabled()).toBe(true);
    expect(await page.locator('#chat-message').isEditable()).toBe(false);
    await page.locator('#chat-message').press('Enter');
    expect(submissions).toHaveLength(1);
    await menu.click();await probe.waitFor();expect(await probe.isDisabled()).toBe(true);
    expect(await page.locator('#chat-acp-default').isDisabled()).toBe(true);
    await menu.press('Escape');
    await page.locator('#chat-send').click();
    await page.getByText('已固定模型：engine = fixture/a；推理程度：depth = light。').waitFor();
    expect(submissions).toHaveLength(2);expect(submissions[0]).toEqual(submissions[1]);
    expect(submissions[0]).toEqual({messageId:expect.stringMatching(/^[0-9a-f-]{36}$/),text:prompt,acpChoice:{catalogId:expect.stringMatching(/^[a-f0-9]{64}$/),model,effort}});
    expect(probes).toBe(1);expect(approvals).toBe(0);expect(await page.locator('#chat-recovery').isVisible()).toBe(false);
    const preview=await context.newPage();await preview.goto(origin);await preview.locator('#token').fill(s.token);
    await preview.locator('#connect button').click();
    await preview.locator('#inbox').getByRole('button',{name:new RegExp(taskId.slice(0,8))}).click();
    await preview.getByText('已固定模型：engine = fixture/a；推理程度：depth = light。').waitFor();
    await preview.close();expect((await s.frames()).map(x=>x.method)).toEqual(['initialize','auth/status','session/new']);
    expect(outputReads).toBe(0);
    await page.getByRole('button',{name:'批准执行'}).click();await page.getByText(/已记录批准/).waitFor();expect(approvals).toBe(1);
    await vi.waitFor(async()=>{
      await s.pump();expect((await s.frames()).filter(x=>x.method==='session/prompt')).toMatchObject([
        {model:model.value,effort:effort.value,key:taskId+':start'}]);
    },{timeout:3000});
    await expect.poll(()=>page.getByRole('button',{name:'查看 Agent 回复'}).count()).toBe(0);
    const firstReply=page.getByText('fixture selection accepted',{exact:true});
    expect(await firstReply.isVisible()).toBe(false);
    expect(await page.locator('#chat-thread').getByText('执行已完成。',{exact:true}).count()).toBe(0);
    // Insertion has happened, but the held first task must not read as completed.
    await page.locator('#chat-message').fill('second fixture turn');
    await page.locator('#chat-send').click();
    await page.getByRole('button',{name:'批准执行'}).waitFor();
    expect(await firstReply.isVisible()).toBe(false);
    expect((await s.frames()).filter(x=>x.method==='session/prompt')).toHaveLength(1);
    await s.releaseReply();
    await vi.waitFor(async()=>{await s.pump();expect(await firstReply.isVisible()).toBe(true);},{timeout:6000});
    await page.getByRole('button',{name:'批准执行'}).click();
    const secondReply=page.getByText('second inline fixture answer',{exact:true});
    await vi.waitFor(async()=>{await s.pump();expect(await secondReply.isVisible()).toBe(true);},{timeout:6000});
    expect(await firstReply.isVisible()).toBe(true);
    expect(approvals).toBe(2);
    expect((await s.frames()).filter(x=>x.method==='session/prompt')).toHaveLength(2);
    // Closing the owner session while discovery is in flight discards its result and all labels.
    holdProbe=true;await menu.click();await page.locator('#chat-choose-model').click();await probe.click();
    await expect.poll(()=>probes).toBeGreaterThanOrEqual(3);
    await page.locator('#chat-show-rail').click();await page.locator('#chat-lock').click();release!();await page.locator('#chat-connect').waitFor();
    expect(await page.locator('#chat-acp-models button').count()).toBe(0);
    expect(await page.locator('#chat-executor-name').textContent()).toBe(surface.executorName);
    expect(pageErrors).toEqual([]);
  }finally{try{await browser.close();}finally{await s.close();}}
},30000);
