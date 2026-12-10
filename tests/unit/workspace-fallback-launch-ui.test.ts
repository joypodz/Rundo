import {createRequire} from 'node:module';
import {join} from 'node:path';
import {runInNewContext} from 'node:vm';
import {expect,it,vi} from 'vitest';
import {runtimeCss,runtimeHtml,runtimeJs} from '../../apps/web/src/workspace/assets.ts';
import {mountFallbackLaunchJs} from '../../apps/web/src/workspace/fallback-launch.ts';

const id='00000000-0000-4000-8000-000000000001',aid='00000000-0000-4000-8000-000000000002';
const action='approve-primary-and-authorize-one-fallback-v1',digest='a'.repeat(64),primary='b'.repeat(64);
const instruction='只分析剩余工作：\n<script>not markup</script>';
function sample(){
  return {action,digest,disclosure:'此授权可启动一个备用 Agent。',reviewExpiresAt:Date.now()+60_000,
    recipe:{v:1,tenant:'tenant',owner:'owner',workspace:'project',threadId:'direct',sourceTaskId:id,sourceApprovalId:aid,
      sourceActionDigest:primary,sourceRevision:'c'.repeat(64),targetRevision:'d'.repeat(64),sourceAgentId:'codex',targetAgentId:'backup',
      sourceModel:'agent-default',targetModel:'agent-default',access:'unrestricted',trigger:'sealed-429',maxAttempts:1,
      context:'none',instruction,expiresAt:Date.now()+90_000}};
}
class Element{
  tag:string;children:Element[]=[];textContent='';value='';hidden=false;disabled=false;onclick?:()=>unknown;
  constructor(tag:string){this.tag=tag;}
  append(...nodes:Element[]){this.children.push(...nodes);}
  replaceChildren(...nodes:Element[]){this.children=nodes;}
  setAttribute(){}
  all():Element[]{return [this,...this.children.flatMap(n=>n.all())];}
}
function mount(request:ReturnType<typeof vi.fn>,pending=true){
  const body=new Element('section');
  const ctx={TextEncoder,document:{createElement:(tag:string)=>new Element(tag)},setTimeout,clearTimeout};
  const control=runInNewContext('('+mountFallbackLaunchJs+')',ctx)(body,id,()=>pending?{id:aid,digest:primary}:undefined,request,()=>true,vi.fn());
  const el=(find:(n:Element)=>boolean)=>body.all().find(find)!;
  const button=(prefix:string)=>el(n=>n.tag==='button'&&n.textContent.startsWith(prefix));
  const preview=async()=>{await button('另选').onclick!();el(n=>n.tag==='textarea').value=instruction;await button('预览').onclick!();};
  return {body,button,preview,el,control,loadDetail:()=>{pending=true;control.sync();},approveOther:()=>{pending=false;control.sync();}};
}
const tick=()=>new Promise<void>(resolve=>setImmediate(resolve));
it('separates normal approvals and record-only receipts from exact automatic consent and revocation',async()=>{
  const request=vi.fn().mockResolvedValueOnce({state:'available'}).mockResolvedValueOnce(sample())
    .mockResolvedValueOnce({state:'armed',digest}).mockResolvedValueOnce({state:'revoked',digest});
  const x=mount(request);await tick();
  expect(x.body.hidden).toBe(false);expect(request.mock.calls).toEqual([['']]);await x.preview();
  expect(x.el(n=>n.tag==='pre').textContent).toBe(instruction);
  expect(x.body.all().some(n=>n.textContent.includes('本机用户权限'))).toBe(true);
  await x.button('批准原任务').onclick!();await x.button('批准原任务').onclick!();await x.button('撤销').onclick!();
  expect(request.mock.calls).toEqual([[''],['/preview',{approvalId:aid,actionDigest:primary,instruction}],
    ['/confirm',{action,digest}],['/revoke',{action:'revoke-one-fallback-v1',digest}]]);
  expect(x.body.all().some(n=>n.textContent.includes('这不取消已批准的原任务'))).toBe(true);x.control.close();
});
it('waits for the full primary review instead of treating the initial submission receipt as approval',async()=>{
  const request=vi.fn().mockResolvedValue({state:'available'}),x=mount(request,false);await tick();
  expect(x.body.hidden).toBe(true);expect(request.mock.calls).toEqual([['']]);
  x.loadDetail();await tick();expect(x.body.hidden).toBe(false);expect(request.mock.calls).toEqual([[''],['']]);x.control.close();
});
it('rejects mismatched, record-only, expired and opaque previews before a write',async()=>{
  const base=sample();
  for(const value of [{...base,action:'approve-primary-and-record-only-v1'},{...base,reviewExpiresAt:Date.now()-1},
    {...base,recordOnly:true},{...base,recipe:{...base.recipe,context:'automatic'}},
    {...base,recipe:{...base.recipe,sourceTaskId:aid}},{...base,recipe:{...base.recipe,instruction:'other'}},
    {...base,recipe:{...base.recipe,targetModel:'different'}}]){
    const request=vi.fn().mockResolvedValueOnce({state:'available'}).mockResolvedValueOnce(value);
    const x=mount(request);await tick();await x.preview();await x.button('批准原任务').onclick!();
    expect(x.el(n=>n.tag==='pre').textContent).toBe('');expect(request).toHaveBeenCalledTimes(2);x.control.close();
  }
});
it('uncertain POST reads once, never accepts another grant digest and never retries a write automatically',async()=>{
  const request=vi.fn().mockResolvedValueOnce({state:'available'}).mockResolvedValueOnce(sample())
    .mockRejectedValueOnce(Error('lost')).mockResolvedValueOnce({state:'armed',digest:'f'.repeat(64)})
    .mockResolvedValueOnce({state:'spent',digest});
  const x=mount(request);await tick();await x.preview();await x.button('批准原任务').onclick!();
  expect(x.button('撤销').hidden).toBe(true);await x.button('核对授权').onclick!();await tick();
  expect(x.body.all().some(n=>n.textContent.includes('这不代表任务成功'))).toBe(true);
  expect(request.mock.calls.map(x=>x[0])).toEqual(['','/preview','/confirm','','']);x.control.close();
});
it('invalidates the review when primary approval changes and ignores late replies after navigation',async()=>{
  const request=vi.fn().mockResolvedValueOnce({state:'available'}).mockResolvedValueOnce(sample())
    .mockRejectedValueOnce(Error('404'));
  const x=mount(request);await tick();await x.preview();x.approveOther();await x.button('批准原任务').onclick!();await tick();
  expect(x.body.hidden).toBe(true);expect(request.mock.calls.map(c=>c[0])).toEqual(['','/preview','']);x.control.close();
  let finish!:(v:unknown)=>void;
  const wait=new Promise<unknown>(done=>{finish=done;});
  const r=vi.fn().mockResolvedValueOnce({state:'available'}).mockReturnValueOnce(wait);
  const y=mount(r);await tick();const old=y.button('批准原任务'),p=y.preview();await tick();
  y.control.close();finish(sample());await p;await old.onclick!();
  expect(y.body.children).toEqual([]);expect(r).toHaveBeenCalledTimes(2);
});

type Wire={request():{url():string;headers():Record<string,string>;postData():string|null};
  abort():Promise<void>;fulfill(r:{status:number;contentType:string;body:string}):Promise<void>};
const browserTool=process.env.RUNDO_BROWSER_TOOL,executable=process.env.RUNDO_BROWSER_EXECUTABLE;
if(browserTool&&executable)it('serves both normal and explicit one-shot approval paths in the real Chromium Workspace without any live Agent',async()=>{
  const {chromium}=createRequire(join(browserTool,'proof.cjs'))('playwright-core');
  const browser=await chromium.launch({executablePath:executable,headless:true,chromiumSandbox:true,args:['--no-proxy-server','--disable-background-networking']});
  try{
    const context=await browser.newContext({serviceWorkers:'block'}),page=await context.newPage();
    const errors:string[]=[],writes:{path:string;body:Record<string,unknown>}[]=[],reads:string[]=[];
    page.on('pageerror',(e:Error)=>errors.push(e.message));
    const origin='http://127.0.0.1:19832',base='/v1/runtime/tasks',task=base+'/'+id,route=task+'/fallback-launch',token='aa'.repeat(32);
    let feature=false,state='available';
    await context.route('**/*',async(w:Wire)=>{
      const req=w.request(),u=new URL(req.url()),p=u.pathname;if(u.origin!==origin)return w.abort();
      const reply=(body:string,contentType:string,status=200)=>w.fulfill({body,contentType,status});
      const json=(data:unknown,status=200)=>reply(JSON.stringify(data),'application/json',status);
      if(p==='/')return reply(runtimeHtml,'text/html;charset=utf-8');
      if(p==='/assets/workspace.js')return reply(runtimeJs,'application/javascript;charset=utf-8');
      if(p==='/assets/workspace.css')return reply(runtimeCss,'text/css;charset=utf-8');
      if(req.headers().authorization!=='Bearer rundo-owner-'+token)return json({},401);
      if(p===base+'/features')return json(feature?{fallbackLaunch:true}:{});
      if(p===base)return json({items:[{id,lane:'attention',state:'queued',attention:'task'}]});
      if(p===task)return json({task:{id,state:'queued',approval:{state:'pending',id:aid,actionDigest:primary},promptReview:{actionDigest:primary,text:'只读原任务'}}});
      if(p===task+'/tree')return json({nodes:[]});
      if(p===route){reads.push(p);return json(state==='available'?{state}:{state,digest});}
      if(p.startsWith(route+'/')||p===task+'/approval'){
        writes.push({path:p,body:JSON.parse(req.postData()??'{}')});
        if(p===route+'/preview')return json(sample());
        if(p===route+'/confirm')state='armed';if(p===route+'/revoke')state='revoked';
        return json({state,digest});
      }
      return json({},404);
    });
    await page.goto(origin);const connect=async()=>{
      await page.locator('#token').fill(token);await page.locator('#connect button').click();
      await page.locator('#inbox-lanes button').first().click();await page.getByText('只读原任务',{exact:true}).waitFor();
    };
    await connect();expect(await page.locator('#fallback-launch').isVisible()).toBe(false);
    await page.locator('#start').click();await vi.waitFor(()=>expect(writes).toHaveLength(1));
    expect(writes[0]?.path).toBe(task+'/approval');expect(reads).toEqual([]);
    feature=true;await connect();
    const pane=page.locator('#fallback-launch');
    await pane.getByRole('button',{name:/另选/}).click();await pane.getByRole('textbox').fill(instruction);
    await pane.getByRole('button',{name:'预览备用接班授权'}).click();await pane.locator('pre').waitFor();
    expect(await pane.locator('pre').textContent()).toBe(instruction);expect(await pane.locator('pre script').count()).toBe(0);
    expect(writes.map(w=>w.path)).toEqual([task+'/approval',route+'/preview']);
    await pane.getByRole('button',{name:/批准原任务，并允许/}).click();await pane.getByRole('button',{name:/撤销尚未/}).click();
    await pane.getByText(/备用授权已撤销/).waitFor();
    expect(writes.slice(-2).map(w=>w.body)).toEqual([{action,digest},{action:'revoke-one-fallback-v1',digest}]);expect(errors).toEqual([]);
  }finally{await browser.close();}
},20_000);

if(browserTool&&executable&&['linux','darwin'].includes(process.platform))it('Chromium grants one conditional launch through the real local HTTP surface, SQLite and two synthetic ACP processes',async()=>{
  const {chromium}=createRequire(join(browserTool,'proof.cjs'))('playwright-core');
  const {mkdir,mkdtemp,realpath,readFile,rm}=await import('node:fs/promises'),{existsSync}=await import('node:fs');
  const {tmpdir}=await import('node:os'),{fileURLToPath}=await import('node:url');
  const {startLocalRuntime}=await import('../../apps/server/src/runtime/local.ts');
  const {initLocalToken,readLocalToken}=await import('../../packages/protocol/src/local/token.ts');
  const dir=await realpath(await mkdtemp(join(tmpdir(),'rundo-ui-one-fallback-'))),work=join(dir,'work'),home=join(dir,'home');
  const log=join(dir,'backup.jsonl'),peer=fileURLToPath(new URL('../helpers/acp-v2-session-peer.mjs',import.meta.url));
  const approved='Only report the synthetic verification result; do not change files.';
  const browser=await chromium.launch({executablePath:executable,headless:true,chromiumSandbox:true,args:['--no-proxy-server','--disable-background-networking']});
  let service:Awaited<ReturnType<typeof startLocalRuntime>>|undefined;
  try{
    await mkdir(work);await initLocalToken(home);
    const bin=await realpath(process.execPath);
    service=await startLocalRuntime({directory:home,port:0,tenant:'tenant',owner:'owner',agent:{workspace:'work',root:work,
      executable:bin,args:[peer,'rate-limit-confirmed','durable-fixture',join(dir,'primary.jsonl')],
      handoffExitProof:true,codexFailureSignal:'air-v1'},handoff:{agentId:'alternate',policy:'same-host-unrestricted',
      onRateLimit:'review',authorizeRateLimitFallback:true,executable:bin,args:[peer,'one-fallback-proof','durable-fixture',log]}});
    const origin=service.url,context=await browser.newContext({serviceWorkers:'block'}),page=await context.newPage();
    page.setDefaultTimeout(4500);const writes:string[]=[],errors:string[]=[];page.on('pageerror',(e:Error)=>errors.push(e.message));
    await context.route('**/*',async(w:{request():{url():string;method():string};abort():Promise<void>;continue():Promise<void>})=>{
      const u=new URL(w.request().url());if(u.origin!==origin)return w.abort();
      if(w.request().method()==='POST')writes.push(u.pathname);
      return w.continue();
    });
    await page.goto(origin);await page.locator('#token').fill(await readLocalToken(home));await page.locator('#connect button').click();
    await page.locator('#prompt').fill('synthetic approved text');await page.locator('#submit-button').click();
    const panel=page.locator('#fallback-launch');
    await panel.getByRole('button',{name:/另选/}).click();await panel.getByRole('textbox').fill(approved);
    await panel.getByRole('button',{name:'预览备用接班授权'}).click();await panel.locator('pre').waitFor();
    expect(await panel.locator('pre').textContent()).toBe(approved);expect(existsSync(log)).toBe(false);
    expect(writes.filter(s=>s.endsWith('/confirm')||s.endsWith('/approval'))).toEqual([]);
    await panel.getByRole('button',{name:/批准原任务，并允许/}).click();
    await vi.waitFor(async()=>{expect(existsSync(log)).toBe(true);expect((await readFile(log,'utf8')).trim().split('\n').map(l=>JSON.parse(l)))
      .toEqual([{event:'spawn'},{event:'prompt',prompt:[{type:'text',text:approved}]}]);},{timeout:15_000,interval:50});
    await panel.getByRole('button',{name:'核对授权状态'}).click();
    await panel.getByText(/一次启动权限已消耗/).waitFor();await panel.getByRole('button',{name:'查看备用任务'}).click();
    await page.locator('#phase').getByText('已成功',{exact:true}).waitFor();
    expect(writes.filter(p=>p.endsWith('/fallback-launch/confirm'))).toHaveLength(1);
    expect(writes.filter(p=>p.endsWith('/approval'))).toEqual([]);expect(errors).toEqual([]);
  }finally{await browser.close();await service?.close();await rm(dir,{recursive:true,force:true});}
},30_000);
