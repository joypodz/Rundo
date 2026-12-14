import {randomUUID} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {expect,it,vi} from 'vitest';
import {listenRuntimeLoopback} from '../../apps/server/src/runtime/loopback.ts';
import {directoryLab,routes} from '../helpers/runtime-proof/directory.ts';

it('lists a bounded owner overview, reveals only opted-in Web subjects and never starts a task',async()=>{
  const lab=await directoryLab(),s=await lab.start();
  try{
    const ids=new Set<string>();
    for(let i=0;i<8;i++){
      const r=await s.call('',{messageId:randomUUID(),text:'申请第 '+i+' 项\n仅在核对时显示'});
      expect(r.ok).toBe(true);ids.add((await r.json()).task.id);
    }
    const url='/activity?lane=overview&source=web';
    const result=await s.call(url);
    expect(result.headers.get('Cache-Control')).toBe('no-store');
    const view=await result.json();
    expect(view.groups.map((g:{lane:string})=>g.lane)).toEqual(['attention','running','history']);
    const queue=view.groups[0];
    expect(queue.more).toBe(true);expect(queue.items).toHaveLength(6);
    const full=await s.get('/activity?lane=attention');
    expect(new Set(full.items.map((row:{id:string})=>row.id))).toEqual(ids);
    const id=queue.items[0].id,detail='/'+id+'/overview';
    const overview=await s.get(detail);
    expect(overview.task).toMatchObject({id,state:'queued',approved:false,attention:'task',createdAt:expect.any(Number)});
    expect(JSON.stringify([overview,view,full])).not.toMatch(/申请第|核对时|actionDigest|approvalId|promptReview|thread|messageId|externalId/);
    const titled=await s.get(url+'&titles=1');
    expect(titled.groups[0].items[0].title).toMatch(/^申请第 \d 项$/);
    expect(JSON.stringify(titled)).not.toContain('仅在核对时显示');
    expect((await s.call(detail+'?view=origin')).status).toBe(404);
    expect((await s.call('/'+randomUUID()+'/overview')).status).toBe(404);
    for(const path of [detail,url]){
      expect((await s.call(path,undefined,{authorization:'Bearer invalid'})).status).toBe(401);
      expect((await s.call(path,undefined,{origin:'https://foreign.invalid'})).ok).toBe(false);
    }
    for(const suffix of ['&after=0.0.'+id,'&titles=0','&titles=true'])
      expect((await s.call(url+suffix)).status).toBe(400);
    expect((await s.call('/activity?lane=overview&source=unknown')).status).toBe(400);
    await s.runtime.pump();
    expect((await lab.primary()).filter(f=>f.method==='session/prompt')).toEqual([]);
    expect((await s.get('/'+id)).task.approval.state).toBe('pending');
  }finally{await s.close();await lab.close();}
});

it('marks expired approvals as non-actionable even before the worker next projects them',async()=>{
  let now=Date.now();
  const lab=await directoryLab(),s=await lab.start(lab.config,()=>now);
  try{
    const {task}=await (await s.call('',{messageId:randomUUID(),text:'待审批'})).json();
    const path='/'+task.id+'/overview';
    expect((await s.get(path)).task.reviewExpired).toBeUndefined();
    now=task.approval.expiresAt;
    expect((await s.get(path)).task.reviewExpired).toBe(true);
    expect((await s.approve(task.id)).status).toBe(409);
    expect(await lab.primary()).toEqual([]);
  }finally{await s.close();await lab.close();}
});

const tool=process.env.RUNDO_BROWSER_TOOL,executablePath=process.env.RUNDO_BROWSER_EXECUTABLE;
if(tool&&executablePath)it.each([1440,390])('Chromium %i: Web output and drafts survive a different approval, resize and return',async width=>{
  const lab=await directoryLab();
  const peer=fileURLToPath(new URL('../helpers/runtime-proof/hold-peer.mjs',import.meta.url));
  const s=await lab.start({...lab.config,additionalAgents:undefined,agent:{...lab.config.agent,args:[peer,lab.dir]}});
  const listener=await listenRuntimeLoopback(s.runtime);
  const {chromium}=createRequire(join(tool,'proof.cjs'))('playwright-core');
  const browser=await chromium.launch({executablePath,headless:true,chromiumSandbox:true,
    args:['--disable-background-networking','--no-proxy-server','--disable-extensions']});
  try{
    const other='汇总本月的客户对账记录',first='整理发票导出样表',draft='加一列付款日期';
    const pending=(await (await s.call('',{messageId:randomUUID(),text:other})).json()).task;
    const context=await browser.newContext({viewport:{width,height:880},colorScheme:width<500?'dark':'light',
      serviceWorkers:'block',locale:'zh-CN'});
    const writes:string[]=[],errors:string[]=[],reads:string[]=[];
    await context.route('**/*',(route:{request():{url():string;method():string};continue():Promise<void>;abort():Promise<void>})=>{
      const r=route.request(),url=new URL(r.url());
      if(url.origin!==listener.url)return route.abort();
      if(url.pathname.startsWith(routes)){
        if(r.method()==='POST')writes.push(url.pathname);
        else reads.push(url.pathname);
      }
      return route.continue();
    });
    const page=await context.newPage(),l=(key:string)=>page.locator('#chat-'+key);
    page.on('pageerror',(err:Error)=>errors.push(err.message));
    page.setDefaultTimeout(6500);
    const shot=async(name:string)=>{
      if(process.env.RUNDO_BROWSER_PROOFS)await page.screenshot({path:join(process.env.RUNDO_BROWSER_PROOFS,'sidebar-'+width+'-'+name+'.png')});
    };
    await page.goto(listener.url+'/chat#rundo-dev='+s.devBrowser.issue());
    const input=l('message'),panel=l('inspector'),thread=l('thread');
    await input.fill(first);
    await l('pick-files').setInputFiles({name:'开票规则.md',mimeType:'text/markdown',buffer:Buffer.from('隐藏参考资料正文')});
    await l('files').getByText('开票规则.md').waitFor();
    await input.press('Enter');
    await l('current').getByRole('button',{name:'批准执行',exact:true}).click();
    await vi.waitFor(async()=>expect(await readFile(join(lab.dir,'wire'),'utf8')).toContain('routed-invoice-'),{timeout:5000});
    await input.fill(draft);
    const articles=thread.locator('article[data-work]');
    const current=await articles.last().getAttribute('data-work');
    expect(current).toBeTruthy();expect(current).not.toBe(pending.id);
    expect(writes).toEqual([routes,routes+'/'+current+'/approval']);
    await l('activity').click();
    const pendingRow=l('activity-rows .item').filter({hasText:pending.id.slice(0,8)});
    await pendingRow.waitFor();
    await shot('feed');
    await pendingRow.click();
    await panel.getByRole('button',{name:'核对完整申请'}).waitFor();
    expect(await panel.innerText()).not.toContain(other);
    expect(reads).not.toContain(routes+'/'+pending.id);
    await panel.getByRole('button',{name:'核对完整申请'}).click();
    const review=l('inspector-review').locator('pre').first();
    expect(await review.textContent()).toBe(other);
    await writeFile(join(lab.dir,'release-invoice'),'ok');
    const reply='已生成发票导出样表。';
    await thread.getByText(reply,{exact:true}).waitFor();
    expect(await review.textContent()).toBe(other);
    expect(await input.inputValue()).toBe(draft);
    expect(await thread.innerText()).not.toContain(other);
    expect(await panel.innerText()).not.toContain(reply);
    await shot('review');
    await page.setViewportSize({width:width===390?1280:375,height:820});
    await page.waitForFunction((modal:boolean)=>document.querySelector('#chat-activities')?.matches(':modal')===modal,width!==390);
    expect(await review.textContent()).toBe(other);
    await page.keyboard.press('Escape');
    await pendingRow.waitFor();
    expect(await pendingRow.evaluate((node:Element)=>node===document.activeElement)).toBe(true);
    await page.setViewportSize({width,height:880});
    await l('activity-rows .item').filter({hasText:first}).click();
    await panel.getByText('开票规则.md').waitFor();
    expect(await panel.innerText()).not.toContain('隐藏参考资料正文');
    await panel.getByText(/执行已完成/).waitFor();
    await shot('overview');
    await panel.getByRole('button',{name:'定位原消息'}).click();
    await l('activities').waitFor({state:'hidden'});
    expect(await input.inputValue()).toBe(draft);
    expect(await thread.innerText()).toContain(reply);
    expect((await s.get('/'+pending.id)).task.approval.state).toBe('pending');
    expect(writes).toEqual([routes,routes+'/'+current+'/approval']);
    expect(errors).toEqual([]);
  }finally{await browser.close();await listener.close();await s.close();await lab.close();}
},25000);

if(tool&&executablePath)it('Chromium: disambiguates equal labels, discards late reads and keeps unsent input on the original task',async()=>{
  const lab=await directoryLab(),peer=fileURLToPath(new URL('../helpers/runtime-proof/hold-peer.mjs',import.meta.url));
  const s=await lab.start({...lab.config,additionalAgents:undefined,agent:{...lab.config.agent,args:[peer,lab.dir]}});
  const listener=await listenRuntimeLoopback(s.runtime);
  const {chromium}=createRequire(join(tool,'proof.cjs'))('playwright-core');
  const browser=await chromium.launch({executablePath,headless:true,chromiumSandbox:true,
    args:['--disable-background-networking','--no-proxy-server','--disable-extensions']});
  const release=Promise.withResolvers<void>(),started=Promise.withResolvers<void>();
  try{
    const title='汇总开票资料',supplement='只看本月的记录',draft='继续整理项目计划';
    const submit=async(text:string)=>(await (await s.call('',{messageId:randomUUID(),text})).json()).task.id as string;
    const a=await submit(title+'\n第一笔申请'),b=await submit(title+'\n第二笔申请');
    const running=await submit('整理发票导出样表');
    await s.approve(running);
    const context=await browser.newContext({viewport:{width:1280,height:820},serviceWorkers:'block',locale:'zh-CN'});
    const writes:string[]=[],errors:string[]=[];
    // Let Chrome send its ordinary authenticated request. Lose only the
    // response after the real handler has committed this exact decision.
    await context.addInitScript((path:string)=>{
      const original=window.fetch;
      window.fetch=async(...args:Parameters<typeof fetch>)=>{
        const result=await original(...args);
        if(result.ok&&new URL(result.url).pathname===path)throw new TypeError('Synthetic lost receipt');
        return result;
      };
    },routes+'/'+b+'/approval');
    await context.route('**/*',async(route:{request():{url():string;method():string};continue():Promise<void>;abort():Promise<void>})=>{
      const r=route.request(),url=new URL(r.url());
      if(url.origin!==listener.url)return route.abort();
      if(r.method()==='POST'&&url.pathname.startsWith(routes))writes.push(url.pathname);
      if(url.pathname===routes+'/'+a){started.resolve();await release.promise;}
      return route.continue();
    });
    const page=await context.newPage(),l=(key:string)=>page.locator('#chat-'+key);
    page.on('pageerror',(err:Error)=>errors.push(err.message));
    page.setDefaultTimeout(6500);
    await page.goto(listener.url+'/chat#rundo-dev='+s.devBrowser.issue());
    await l('message').fill(draft);
    await vi.waitFor(async()=>expect(await readFile(join(lab.dir,'wire'),'utf8')).toContain('routed-invoice-'),{timeout:5000});
    await l('activity').click();
    await l('titles').click();
    const item=(id:string)=>l('activity-rows .item').filter({hasText:id.slice(0,8)});
    for(const id of [a,b])await item(id).getByText(title,{exact:true}).waitFor();
    const review=l('inspector').getByRole('button',{name:'核对完整申请'});
    await item(a).click();await review.click();await started.promise;
    await l('inspector-back').click();
    await item(b).click();await review.click();release.resolve();
    const preview=l('inspector-review').locator('pre').first();
    await preview.waitFor();
    expect(await preview.textContent()).toBe(title+'\n第二笔申请');
    expect(await l('inspector').innerText()).not.toContain('第一笔');
    const reject=l('inspector-review').getByRole('button',{name:'拒绝',exact:true});
    await reject.click();
    await l('facts').getByText(/已取消/).waitFor();
    expect(await l('inspector-note').textContent()).toContain('不会自动重试');
    expect((await s.get('/'+a)).task.approval.state).toBe('pending');
    expect((await s.get('/'+b)).task.approval.state).toBe('rejected');
    await l('inspector-back').click();
    await l('activity-rows .item').filter({hasText:'整理发票导出样表'}).click();
    const edit=l('inspector').getByRole('button',{name:'补充说明',exact:true});
    await edit.click();
    const input=l('input-text');
    await input.fill(supplement);
    await writeFile(join(lab.dir,'release-invoice'),'ok');
    await l('progress-status').getByText(/已保留草稿/).waitFor();
    expect(await input.inputValue()).toBe(supplement);
    expect(await l('input-submit').isDisabled()).toBe(true);
    await l('progress-back').click();await edit.click();
    expect(await input.inputValue()).toBe(supplement);
    expect(await l('input-submit').isDisabled()).toBe(true);
    await l('progress [data-close]').click();
    expect(await l('message').inputValue()).toBe(draft);
    expect(writes).toEqual([routes+'/'+b+'/approval']);
    expect(errors).toEqual([]);
  }finally{release.resolve();await browser.close();await listener.close();await s.close();await lab.close();}
},25000);
