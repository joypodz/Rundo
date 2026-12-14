import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {constants} from 'node:fs';
import {access,lstat,mkdtemp,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {dirname,isAbsolute,join,relative,sep} from 'node:path';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {seedMockChildLog} from './fixtures/child-log.ts';

const usage='用法：node scripts/web-browser-proof.ts --isolated-runner --playwright-root /绝对/依赖目录 --browser /绝对/Chromium [--agent-chat | --production-chat | --synthetic-acp | --synthetic-acp-choice | --synthetic-overlap | --production-runtime | --production-followup | --production-plan | --production-artifact | --production-annotation]';
const version='1.62.0';
const within=(root:string,path:string)=>{
  const rel=relative(root,path);return Boolean(rel)&&!isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+sep);
};
const safePath=(path:string|undefined):path is string=>Boolean(path&&isAbsolute(path)&&!/[\x00-\x1f\x7f]/.test(path));

type Locator={click():Promise<void>;fill(text:string):Promise<void>;press(key:string):Promise<void>;first():Locator};
type Page={
  on(event:'dialog',handler:(dialog:{type():string;message():string;accept():Promise<void>;dismiss():Promise<void>})=>void):void;
  setDefaultTimeout(ms:number):void;
  locator(selector:string):Locator;
  goto(url:string):Promise<{ok():boolean}|null>;
  url():string;
  waitForFunction<A>(check:(arg:A)=>boolean,arg:A,options?:{timeout:number}):Promise<unknown>;
  setViewportSize(size:{width:number;height:number}):Promise<void>;
  evaluate<R>(action:()=>R):Promise<R>;
};
type Browser={
  version():string;
  newContext(options:Record<string,unknown>):Promise<{
    route(glob:string,callback:(route:{request():{url():string;method():string};continue():Promise<void>;abort():Promise<void>;fulfill(input:{status:number;json:unknown}):Promise<void>})=>Promise<void>):Promise<void>;
    newPage():Promise<Page>;
  }>;
  close():Promise<void>;
};
type Playwright={chromium:{launch(options:Record<string,unknown>):Promise<Browser>}};

async function proveSyntheticAcp(playwright:Playwright,binary:string,env:Record<string,string>,allowChoice=false){
  let fixture:Awaited<ReturnType<typeof import('./fixtures/browser-acp.ts')['startSyntheticAcpBrowserFixture']>>|undefined;
  let browser:Browser|undefined,step='合成 ACP 回环服务';
  const assets=process.env.RUNDO_WEB_ASSETS;
  process.env.RUNDO_WEB_ASSETS='built';
  try{
    const {startSyntheticAcpBrowserFixture}=await import('./fixtures/browser-acp.ts');
    fixture=await startSyntheticAcpBrowserFixture(allowChoice);
    const {origin,token,ids}=fixture;
    step='Chromium 沙箱';
    browser=await playwright.chromium.launch({executablePath:binary,headless:true,chromiumSandbox:true,timeout:12000,env,
      args:['--no-proxy-server','--disable-background-networking','--disable-sync','--no-first-run']});
    const context=await browser.newContext({viewport:{width:1440,height:900},serviceWorkers:'block',acceptDownloads:false});
    let denied=false,unexpectedDialog=false;
    await context.route('**/*',route=>{
      if(new URL(route.request().url()).origin===origin)return route.continue();
      denied=true;return route.abort();
    });
    const page=await context.newPage(),loc=(selector:string)=>page.locator(selector);
    page.on('dialog',dialog=>{unexpectedDialog=true;void dialog.dismiss().catch(()=>{});});
    page.setDefaultTimeout(5500);
    const until=<A,>(check:(arg:A)=>boolean,arg:A)=>page.waitForFunction(check,arg,{timeout:5500});
    async function showTask(id:string){
      await loc('#web-id').fill(id);await loc('#find').click();
      await until(expected=>{
        const idField=document.querySelector<HTMLInputElement>('#web-id');
        const panel=document.querySelector<HTMLElement>('#session-model-panel');
        return idField?.value===expected&&!!panel&&!panel.hidden;
      },id);
      await loc('#canvas-tab-execution').click();await loc('#session-model-read').click();
    }
    const contains=(expected:[string,string])=>until(([model,effort,writable])=>{
      const box=document.querySelector<HTMLElement>('#session-model-result');
      return !!box&&!box.hidden&&!!box.textContent?.includes('当前：'+model)&&
        box.textContent.includes('当前：'+effort)&&!box.querySelector('select,input,textarea')&&
        (writable?Boolean(box.querySelector('button')):!box.querySelector('button'));
    },[...expected,allowChoice] as const);
    step='构建版 Web 授权';
    const web=origin+'/__test/workspace';
    if(!(await page.goto(web))?.ok()||page.url()!==web)throw Error('回环页面不可用');
    await until(()=>Boolean(document.querySelector('main.rundo-web-built')),null);
    await loc('#web-token').fill(token);
    await loc('#unlock-form button:not(#lock)').click();
    step='当前合成模型和推理档位';
    await showTask(ids[0]!);
    await contains(['示例模型甲','示例快速']);
    if(allowChoice){
      step='分别选择同一合成会话的模型和推理';
      await loc('#session-model-result button:has-text("选择：示例模型乙")').click();
      await contains(['示例模型乙','示例快速']);
      await loc('#session-model-result button:has-text("选择：示例深入")').click();
    }else fixture.change();
    await contains(['示例模型乙','示例深入']);
    step='断开合成连接后清除';
    fixture.disconnect();
    await until(()=>document.querySelector<HTMLElement>('#session-model-result')?.hidden===true&&
      document.querySelector('#session-model-result')?.textContent==='',null);
    step='切换任务并锁屏';
    await showTask(ids[1]!);
    await contains(['示例模型甲','示例快速']);
    await loc('#lock').click();
    await until(()=>document.querySelector<HTMLElement>('#session-model-panel')?.hidden===true&&
      document.querySelector('#session-model-result')?.textContent==='',null);
    const chromium=browser.version();
    if(denied||unexpectedDialog||!fixture.onlyExpected()||!/^\d+(?:\.\d+){1,4}$/.test(chromium))throw Error('运行不满足隔离要求');
    console.log(JSON.stringify({v:1,chromium,backend:'sqlite-synthetic-acp-loopback',builtAssets:true,
      advertisedModelsAndEffort:true,liveOptionReplacement:true,disconnectedCleanup:true,lockCleanup:true,
      readOnly:!allowChoice,explicitSyntheticModelChoice:allowChoice,realAgent:false,manualVisualReview:false}));
  }catch{throw Error('浏览器验收未通过：'+step+'。未输出令牌、地址或浏览器日志。');}
  finally{
    if(assets===undefined)delete process.env.RUNDO_WEB_ASSETS;else process.env.RUNDO_WEB_ASSETS=assets;
    await browser?.close().catch(()=>{});
    await fixture?.close();
  }
}

async function proveSyntheticOverlap(playwright:Playwright,binary:string,env:Record<string,string>){
  const assets=process.env.RUNDO_WEB_ASSETS;
  process.env.RUNDO_WEB_ASSETS='built';
  let browser:Browser|undefined,step='浏览器沙箱';
  const diagnostics:number[]=[];
  try{
    browser=await playwright.chromium.launch({executablePath:binary,headless:true,chromiumSandbox:true,timeout:12000,env,
      args:['--no-proxy-server','--disable-background-networking','--disable-sync','--no-first-run']});
    const {overlapInput,startSyntheticOverlap}=await import('./fixtures/browser-overlap.ts');
    for(const fail of [false,true]){
      step=fail?'模拟首个详情读取失败':'挂起原任务并继续接单';
      const fixture=await startSyntheticOverlap(fail);
      try{
        const {origin,token,first,sentinel}=fixture;
        const context=await browser.newContext({viewport:{width:1440,height:900},serviceWorkers:'block',acceptDownloads:false});
        let denied=false,dialog=false;
        await context.route('**/*',route=>{
          if(new URL(route.request().url()).origin===origin)return route.continue();
          denied=true;return route.abort();
        });
        const page=await context.newPage(),loc=(selector:string)=>page.locator(selector);
        page.on('dialog',event=>{dialog=true;void event.dismiss().catch(()=>{});});
        page.setDefaultTimeout(6000);
        const until=<A,>(check:(arg:A)=>boolean,arg:A)=>page.waitForFunction(check,arg,{timeout:6000});
        const enabled=(selector:string)=>until(s=>!!document.querySelector<HTMLButtonElement>(s)&&
          !document.querySelector<HTMLButtonElement>(s)!.disabled,selector);
        const contains=(selector:string,text:string)=>until(p=>
          (document.querySelector(p.selector)?.textContent??'').includes(p.text),{selector,text});
        if(!(await page.goto(origin+'/__test/workspace'))?.ok()||page.url()!==origin+'/__test/workspace')throw Error('未打开构建版 Mock');
        await loc('#web-token').fill(token);await loc('#unlock-form button:not(#lock)').click();
        await loc('#web-id').fill(first);await loc('#find').click();
        await contains('#web-output',first);
        await loc('#canvas-tab-execution').click();
        await enabled('#execution-follow');await loc('#execution-follow').click();
        await contains('#execution-status','正在跟随');
        for(let i=0;i<60&&fixture.snapshot().follows===0;i++)await delay(20);
        if(fixture.snapshot().follows<1)throw Error('未打开原任务 SSE');
        if(await page.evaluate(()=>(document.querySelector<HTMLTextAreaElement>('#web-prompt')?.value??'')!==''))throw Error('工作区带入旧任务');
        await loc('#web-prompt').fill(overlapInput);
        await enabled('#send');
        const submittedAt=performance.now();
        await loc('#send').click();
        const expectedStatus=fail?'已接单，暂时无法读取详情':'已接单。状态和审批要求见下方。';
        await contains('#web-status',expectedStatus);
        const before=fixture.snapshot();
        if(!before.accepted||before.accepted===first||before.submissions!==1||before.originalState!=='running'||
          !before.originalExecutionPreserved||before.cancelAsked||before.starts!==1||before.acceptedState!=='queued'||
          !before.independentApproval||!before.sameSource||!before.correctInput||before.syntheticErrors!==(fail?1:0))
          throw Error('B 的原接单或 A 的独立运行没有核实');
        diagnostics.push(Math.round(performance.now()-submittedAt));
        await contains('#web-output',before.accepted);
        await until(value=>document.querySelector<HTMLInputElement>('#web-id')?.value===value,before.accepted);
        if(fail){
          step='重读接单 ID，不重复提交';
          await loc('#find').click();
          await contains('#web-status','已读取状态。');
          await enabled('#approve');
          const after=fixture.snapshot();
          if(after.details<2||after.submissions!==1||after.accepted!==before.accepted||after.originalState!=='running')
            throw Error('详情重读改变接单');
        }else await enabled('#approve');
        await until(privateA=>!(document.querySelector('#web-output')?.textContent??'').includes(privateA),sentinel);
        step='独立审批与后台任务分组';
        await loc('#inbox-read').click();
        await until(({a,b})=>{
          const groups=[...document.querySelectorAll('#web-inbox > h3')];
          const panel=(title:string)=>groups.find(group=>group.textContent===title)?.nextElementSibling?.textContent??'';
          const attention=panel('需要核对'),running=panel('后台进行中');
          return attention.includes(b)&&!attention.includes(a)&&running.includes(a)&&!running.includes(b);
        },{a:first,b:before.accepted});
        step='释放 A 原执行并清空浏览器';
        await fixture.release();
        const final=fixture.snapshot();
        if(final.originalState!=='succeeded'||!final.originalExecutionPreserved||final.starts!==1||
          final.cancelAsked||final.accepted!==before.accepted||final.acceptedState!=='queued')
          throw Error('原执行释放或 B 审批隔离有误');
        await loc('#lock').click();
        await until(()=>document.querySelector<HTMLInputElement>('#web-id')?.value===''&&
          document.querySelector('#web-output')?.textContent===''&&document.querySelector('#execution-records')?.textContent==='',null);
        if(denied||dialog)throw Error('验收出现非回环请求或对话框');
      }finally{await fixture.close();}
    }
    console.log(JSON.stringify({v:1,chromium:browser.version(),backend:'sqlite-mock-loopback',
      acknowledgedBeforeRelease:true,detailReadRetryWithoutResubmit:true,scopeCleared:true,
      browserOutcomeDisplayMs:diagnostics,latencySla:false,realAgent:false}));
  }catch{throw Error('并行接单浏览器验收未通过：'+step+'。未输出令牌、地址或浏览器日志。');}
  finally{
    await browser?.close().catch(()=>{});
    if(assets===undefined)delete process.env.RUNDO_WEB_ASSETS;else process.env.RUNDO_WEB_ASSETS=assets;
  }
}

async function proveProductionRuntime(playwright:Playwright,binary:string,env:Record<string,string>,root:string,followup=false,planMode=false,artifactMode=false,annotationMode=false,chatMode=false){
  const {createRuntimeApp}=await import('../apps/server/src/runtime/app.ts');
  const {listenRuntimeLoopback}=await import('../apps/server/src/runtime/loopback.ts');
  const {runtimeArtifactReader}=await import('../apps/server/src/runtime/artifact-reader.ts');
  const owner={tenant:'proof',actor:'owner'},ownerToken=randomBytes(32).toString('hex');
  const db=new DatabaseSync(':memory:');
  let runtime:ReturnType<typeof createRuntimeApp>|undefined,server:Awaited<ReturnType<typeof listenRuntimeLoopback>>|undefined;
  let browser:Browser|undefined,step='生产运行端',chatLaunches=0;
  try{
    await writeFile(join(root,'approval.txt'),'synthetic proof',{flag:'wx',mode:0o600});
    if(artifactMode){
      const options={flag:'wx',mode:0o600};
      await writeFile(join(root,'report.md'),'<script>synthetic inert report</script>',options);
      await writeFile(join(root,'workspace-reference.md'),'synthetic selected file',options);
      await writeFile(join(root,'fixture.ts'),'old\nkeep\nbefore\n',options);
      await writeFile(join(root,'candidate.diff'),'--- a/fixture.ts\n+++ b/fixture.ts\n@@ -1 +1 @@\n-old\n+new\n@@ -3 +3 @@\n-before\n+after\n',options);
    }
    const executable=await realpath(process.execPath);
    const peer=fileURLToPath(new URL(followup?'../tests/helpers/acp-v2-live-followup-peer.mjs':'../tests/helpers/acp-v2-session-peer.mjs',import.meta.url));
    runtime=createRuntimeApp({db,owner,ownerToken,driverId:'local-acp',enableReadReview:true,orchestration:planMode?{workspace:'runtime-proof'}:undefined,
      agentReadiness:chatMode?async()=>({label:'Fixture Agent',handshake:'confirmed',authentication:'not_required'}):undefined,
      readArtifact:artifactMode||annotationMode?runtimeArtifactReader(root,()=>true):undefined,hooks:{
      async bind(_actor,task){if(chatMode)chatLaunches++;return {agent:{executable,cwd:root,args:[peer,chatMode?'chat-lane':annotationMode?'annotation':followup?'steer':'permission',task.id+':start']},
        grant:{owner:owner.actor,workspace:'runtime-proof',root},current:()=>true};},
      onText(){},
      async reconcileResult(_task,evidence){
        if(evidence.stopReason==='end_turn')return {state:'succeeded',summary:'synthetic proof'};
      },
    }});
    server=await listenRuntimeLoopback(runtime);
    const origin=server.url;
    step='Chromium 沙箱';
    browser=await playwright.chromium.launch({executablePath:binary,headless:true,chromiumSandbox:true,timeout:12000,env,
      args:['--no-proxy-server','--disable-background-networking','--disable-sync','--no-first-run']});
    const context=await browser.newContext({viewport:{width:1240,height:800},serviceWorkers:'block',acceptDownloads:false});
    let blocked=false,outputStreamObserved=false,outputDetailObserved=false;
    const chatWrites:string[]=[];
    await context.route('**/*',route=>{
      const url=new URL(route.request().url());
      if(url.origin===origin){
        if(chatMode&&route.request().method()==='POST'&&/^\/v1\/runtime\/tasks(?:\/[a-f0-9-]{36}(?:\/(?:approval|cancel))?)?$/.test(url.pathname))chatWrites.push(url.pathname);
        if(url.pathname.endsWith('/output-stream'))outputStreamObserved=true;
        if(url.pathname.endsWith('/output'))outputDetailObserved=true;
        return route.continue();
      }
      blocked=true;return route.abort();
    });
    const page=await context.newPage();
    page.setDefaultTimeout(6500);
    const loc=(selector:string)=>page.locator(selector);
    if(chatMode){
      // Playwright and the runtime update these counters asynchronously between checkpoints.
      const checkChatCounts=(writes:number,starts:number)=>{
        if(chatWrites.length!==writes||chatLaunches!==starts)throw Error();
      };
      step='生产聊天连接和审批快照';
      if(!(await page.goto(origin+'/chat'))?.ok())throw Error();
      await loc('#chat-token').fill(ownerToken);await loc('#chat-connect button').click();
      step='对话设置只展示真实策略和已登记接入';
      await loc('#chat-options').click();
      await loc('#chat-permission-pill summary').press('Enter');
      await page.waitForFunction(()=>{
        const panel=document.querySelector('#chat-permission-pill[open] .capsule-panel');
        return panel?.textContent?.includes('完全访问未开放')===true&&!panel.querySelector('button,input');
      },null);
      await loc('#chat-permission-pill summary').press('Escape');
      await page.waitForFunction(()=>!document.querySelector('#chat-permission-pill[open]')&&document.activeElement===document.querySelector('#chat-permission-pill summary'),null);
      await loc('#chat-options').press('Escape');
      await loc('#chat-executor').click();await loc('#chat-executor-check').click();
      await page.waitForFunction(()=>document.querySelector('#chat-executor-name')?.textContent==='Fixture Agent'&&
        document.querySelector('#chat-executor-status')?.textContent?.includes('模型和推理档位未上报')===true,null);
      await loc('#chat-executor-close').press('Escape');
      await page.waitForFunction(()=>document.querySelector('#chat-executor-name')?.textContent==='查看接入',null);
      checkChatCounts(0,0);
      step='未识别问答只回填草稿，不覆盖新编辑，也不提交任务';
      await loc('#chat-message').fill('/help synthetic approved text');await loc('#chat-message').press('Enter');
      const reuse=loc('#chat-thread button:has-text("带回输入框")');
      await page.waitForFunction(()=>document.querySelector('#chat-thread')?.textContent?.includes('帮助里没有这个问题的答案')===true,null);
      await loc('#chat-message').fill('尚未发送的新编辑');await reuse.press('Enter');
      await page.waitForFunction(()=>document.querySelector<HTMLTextAreaElement>('#chat-message')?.value==='尚未发送的新编辑'&&
        document.querySelector('#chat-status')?.textContent?.includes('已保留')===true,null);
      await loc('#chat-message').fill('');await reuse.press('Enter');
      await page.waitForFunction(()=>document.querySelector<HTMLTextAreaElement>('#chat-message')?.value==='synthetic approved text'&&
        document.activeElement?.id==='chat-message'&&document.querySelector('#chat-status')?.textContent?.includes('尚未提交')===true,null);
      checkChatCounts(0,0);
      step='核对任务审批快照';
      await loc('#chat-send').click();
      await page.waitForFunction(()=>document.querySelector('#chat-thread details[open] pre')?.textContent==='synthetic approved text',null);
      checkChatCounts(1,0);
      await loc('#chat-thread button:has-text("批准执行")').click();
      await page.waitForFunction(()=>document.querySelector('#chat-status')?.textContent?.includes('已记录批准')===true,null);
      await page.waitForFunction(()=>document.querySelector('#chat-thread')?.textContent?.includes('Agent 正在后台处理')===true,null);
      step='运行期间的问答与追问没有执行或审批副作用';
      await loc('#chat-message').fill('现在后台任务进度如何？');await loc('#chat-message').press('Enter');
      await page.waitForFunction(()=>document.querySelector('#chat-thread')?.textContent?.includes('共 1 项')===true,null);
      await loc('#chat-message').fill('那还有几个在跑？');await loc('#chat-message').press('Enter');
      await page.waitForFunction(()=>document.querySelector('#chat-thread')?.textContent?.includes('其中有 1 项')===true,null);
      checkChatCounts(2,1);
      await loc('#chat-message').fill('另一条明确委派任务');await loc('#chat-send').click();
      await page.waitForFunction(()=>document.querySelector('#chat-thread details[open] pre')?.textContent==='另一条明确委派任务',null);
      checkChatCounts(3,1);
      step='离开聊天不影响后台完成，也不自动读取 Worker 正文';
      await loc('#chat-new').click();
      await loc('#chat-activity').click();
      await loc('#chat-activity-rows .item[data-state=history]').click();
      await page.waitForFunction(()=>document.querySelector('#chat-facts')?.textContent?.includes('执行已完成')===true,null);
      if(outputDetailObserved||outputStreamObserved)throw Error();
      await loc('#chat-inspector button:has-text("查看 Agent 回复")').click();
      await page.waitForFunction(()=>document.querySelector('#chat-inspector-result pre')?.textContent==='fixture output'&&
        document.querySelector('#chat-thread')?.textContent==='',null);
      await loc('#chat-inspector [data-close]').click();
      await loc('#chat-new').click();
      await page.waitForFunction(()=>!document.querySelector('#chat-thread pre')&&localStorage.length===0&&sessionStorage.length===0,null);
      if(blocked||!outputDetailObserved||outputStreamObserved)throw Error();
      console.log(JSON.stringify({v:1,backend:'production-sqlite-synthetic-acp',chat:true,exactApproval:true,backgroundCompletion:true,readOnlyFollowUp:true,localDraftOnly:true,existingDraftPreserved:true,explicitDelegation:true,permissionAndExecutorCapsules:true,
        explicitReply:true,workerStreamNotRequested:true,credentialsNotStored:true,realAgent:false}));
      return;
    }
    step='生产页面连接';
    if(!(await page.goto(origin+'/'))?.ok())throw Error();
    await loc('#token').fill(ownerToken);
    await loc('#connect button').click();
    if(!followup&&!planMode&&!artifactMode){
      step='可渐进披露的工作台设置';
      await loc('#preferences-open').click();
      await loc('#settings-agent summary').click();
      await loc('#settings-connections summary').click();
      await loc('#settings-safety summary').click();
      await page.waitForFunction(()=>document.querySelectorAll('#preferences-dialog details[open]').length===4&&
        document.querySelector('#settings-agent-status')?.textContent?.includes('local-acp')===true&&
        document.querySelector('#settings-connection-status')?.textContent?.includes('未配置 IM 接单')===true&&
        document.querySelector('#settings-read-status')?.textContent?.includes('单次审批')===true,null);
      await loc('#preferences-spend').click();
      await page.waitForFunction(()=>document.querySelector<HTMLDialogElement>('#spend-dialog')?.open===true&&
        document.querySelector<HTMLDialogElement>('#preferences-dialog')?.open===false,null);
      await loc('#spend-dialog form[method="dialog"] button').click();
      await loc('#preferences-open').click();
      await loc('#preferences-pane').press('End');
      await page.waitForFunction(()=>document.querySelector('#preferences-status')?.textContent==='已保存。',null);
      await loc('#preferences-dialog form[method="dialog"] button').click();
      if(!(await page.goto(origin+'/'))?.ok())throw Error();
      await loc('#token').fill(ownerToken);await loc('#connect button').click();
      await loc('#preferences-open').click();
      await page.waitForFunction(()=>document.querySelector<HTMLSelectElement>('#preferences-pane')?.value==='browser',null);
      await loc('#preferences-pane').press('Home');
      await page.waitForFunction(()=>document.querySelector('#preferences-status')?.textContent==='已保存。',null);
      await loc('#preferences-dialog form[method="dialog"] button').click();
    }
    await loc('#prompt').fill(followup?'first':'synthetic approved text');
    if(planMode)await loc('#task-mode').press('ArrowDown');
    await loc('#submit-button').click();
    step='任务审批';
    await page.waitForFunction(()=>document.querySelector('#phase')?.textContent==='等待审批',null,{timeout:6500});
    await page.waitForFunction(()=>document.querySelector('#inbox [data-lane="attention"] button')?.textContent?.includes('任务审批')===true,
      null,{timeout:6500});
    if(artifactMode){
      step='切换工作台视图';
      await loc('#canvas-tab-session').press('ArrowRight');
      await page.waitForFunction(()=>document.querySelector('#canvas-tab-artifacts')?.getAttribute('aria-selected')==='true',null);
      await loc('#canvas-tab-browser').click();
      await page.waitForFunction(()=>document.querySelector('#canvas-tab-browser')?.getAttribute('aria-selected')==='true',null);
      await loc('#canvas-tab-artifacts').click();
      step='任务产物导入与惰性预览';
      await loc('#artifact-path').fill('report.md');
      await loc('#artifact-submit').click();
      await loc('#artifact-list button:has-text("report.md")').click();
      await page.waitForFunction(()=>{
        const preview=document.querySelector('#artifact-preview');
        return preview?.textContent==='<script>synthetic inert report</script>'&&preview.querySelector('script')===null;
      },null,{timeout:6500});
      step='划词批注与重新打开';
      await page.evaluate(()=>{
        const preview=document.querySelector('#artifact-preview')?.firstChild;
        if(!preview)throw Error();
        const range=document.createRange();range.setStart(preview,0);range.setEnd(preview,8);
        const selection=window.getSelection();selection?.removeAllRanges();selection?.addRange(range);
      });
      await loc('#note-capture').click();
      await loc('#note-comment').fill('<b>inert annotation</b>');
      await loc('#note-save').click();
      const saved=()=>page.waitForFunction(()=>{
        const note=document.querySelector('#note-list li');
        return note?.querySelector('blockquote')?.textContent==='<script>'&&
          note.querySelector('p')?.textContent==='<b>inert annotation</b>'&&note.querySelector('b')===null;
      },null,{timeout:6500});
      await saved();
      await loc('#artifact-list button:has-text("report.md")').click();
      await saved();
      step='审批选中的变更块且不修改工作区';
      for(const name of ['fixture.ts','candidate.diff']){
        await loc('#artifact-path').fill(name);await loc('#artifact-submit').click();
        await page.waitForFunction(expected=>Array.from(document.querySelectorAll('#artifact-list button'))
          .some(node=>node.textContent===expected),name);
      }
      await loc('#artifact-list button:has-text("candidate.diff")').click();
      await page.waitForFunction(()=>document.querySelectorAll('#diff-base option').length===2,null);
      await loc('#diff-base').press('ArrowDown');
      await loc('#diff-hunks > div:nth-child(2) input').click();
      await loc('#diff-preview-button').click();
      await page.waitForFunction(()=>document.querySelector('#diff-result')?.textContent==='old\nkeep\nafter\n',null);
      await loc('#diff-accept').click();
      await loc('#diff-saved button').click();
      await page.waitForFunction(()=>document.querySelector('#diff-result')?.textContent==='old\nkeep\nafter\n',null);
      if(await readFile(join(root,'fixture.ts'),'utf8')!=='old\nkeep\nbefore\n')throw Error();
      step='通过 @ 选择私有产物并提交待审批任务';
      await loc('#prompt').fill('Fixture context ');
      await loc('#prompt').press('@');
      await loc('#capsule-items button:has-text("report.md")').click();
      await page.waitForFunction(()=>document.querySelector('#capsule-selection')?.textContent?.includes('report.md')===true,null);
      await loc('#capsule-open').click();
      await loc('#capsule-path').fill('workspace-reference.md');
      await loc('#capsule-add-file').click();
      await page.waitForFunction(()=>document.querySelector('#capsule-selection')?.textContent?.includes('workspace-reference.md')===true,null);
      await loc('#submit-button').click();
      await page.waitForFunction(()=>{
        const prompt=document.querySelector<HTMLTextAreaElement>('#prompt');
        return prompt?.value===''&&document.querySelector('#phase')?.textContent==='等待审批'&&
          document.querySelector('#capsule-selection')?.textContent==='';
      },null,{timeout:6500});
      step='审批前核对原始任务与两个固定快照';
      await page.waitForFunction(()=>{
        const review=document.querySelector('#prompt-review-text'),area=document.querySelector<HTMLElement>('#prompt-review');
        const text=review?.textContent??'';
        return area?.hidden===false&&text.startsWith('Fixture context')&&text.includes('report.md')&&
          text.includes('workspace-reference.md')&&text.includes('<script>')&&!review?.querySelector('script')&&
          document.querySelector<HTMLButtonElement>('#start')?.disabled===false;
      },null,{timeout:6500});
      if(blocked)throw Error();
      console.log(JSON.stringify({v:1,chromium:browser.version(),backend:'production-sqlite-synthetic-acp-loopback',
        productionWeb:true,attentionInbox:true,approvalPromptPreview:true,explicitArtifactImport:true,inertPreview:true,privateRangeNote:true,partialDiffAcceptance:true,workspaceUnchanged:true,explicitContextCapsule:true,explicitFileCapsule:true,canvasTabs:true,realAgent:false}));
      return;
    }
    if(planMode){
      step='计划编辑与非全部步骤确认';
      await loc('#plan-add').click();
      await loc('#plan-steps textarea[aria-label="步骤 1 内容"]').fill('synthetic selected step');
      await loc('#plan-add').click();
      await loc('#plan-steps textarea[aria-label="步骤 2 内容"]').fill('synthetic omitted step');
      await loc('#plan-steps > div:nth-child(2) input').click();
      await loc('#plan-save').click();
      await loc('#plan-confirm').click();
      await page.waitForFunction(()=>{
        const state=document.querySelector('#plan-state')?.textContent??'';
        const children=document.querySelectorAll('#tree button');
        return state.includes('已确认')&&children.length===1&&children[0]?.textContent?.includes('等待审批');
      },null,{timeout:6500});
      step='切换子会话并保留根任务拓扑';
      await loc('#tree button:has-text("子任务")').click();
      await page.waitForFunction(()=>document.querySelector('#tree [aria-current=true]')?.textContent?.includes('子任务')===true&&
        Array.from(document.querySelectorAll('#tree button')).some(node=>node.textContent?.includes('主任务')),null,{timeout:6500});
      if(blocked)throw Error();
      console.log(JSON.stringify({v:1,chromium:browser.version(),backend:'production-sqlite-synthetic-acp-loopback',
        productionWeb:true,attentionInbox:true,planCard:true,selectedChildrenOnly:true,childApprovalPending:true,rootTopologyRetained:true,realAgent:false}));
      return;
    }
    if(annotationMode){
      step='创建批注不会触发任务执行';
      await loc('#canvas-tab-artifacts').click();
      await loc('#artifact-path').fill('approval.txt');
      await loc('#artifact-submit').click();
      await loc('#artifact-list button:has-text("approval.txt")').click();
      await page.waitForFunction(()=>document.querySelector('#artifact-preview')?.textContent==='synthetic proof',null);
      await page.evaluate(()=>{
        const preview=document.querySelector('#artifact-preview')?.firstChild;
        if(!preview)throw Error();
        const range=document.createRange();range.setStart(preview,0);range.setEnd(preview,9);
        const selection=window.getSelection();selection?.removeAllRanges();selection?.addRange(range);
      });
      await loc('#note-capture').click();
      await loc('#note-comment').fill('fixture followup note');
      await loc('#note-save').click();
      await page.waitForFunction(()=>document.querySelector('#note-list li')?.textContent?.includes('fixture followup note')===true&&
        document.querySelector('#note-list button')===null,null);
    }
    await loc('#start').click();
    if(annotationMode){
      step='将批注发送到同会话的后续审批';
      await loc('#note-list button:has-text("将这条批注送入后续审批")').click();
      await page.waitForFunction(()=>document.querySelector('#status')?.textContent==='批注已送审，尚未发送给 Agent。',null);
      await loc('#followup-list button:has-text("批准这条后续消息")').click();
    }else if(followup){
      step='同会话转向审批';
      await loc('#followup-text').fill('approved supplement');
      await loc('#followup-mode').press('ArrowDown');
      await loc('#followup-submit').click();
      await loc('#followup-list button:has-text("批准这条后续消息")').click();
    }else{
      step='一次性读取审批';
      await loc('#read-approve').click();
    }
    step='终态与明文输出';
    await page.waitForFunction(()=>document.querySelector('#phase')?.textContent==='已成功',null,{timeout:6500});
    step='折叠的真实任务时间线';
    await page.waitForFunction(()=>{
      const entries=[...document.querySelectorAll<HTMLDetailsElement>('#timeline-list details')];
      return entries.every(entry=>!entry.open)&&entries.at(-1)?.querySelector('summary')?.textContent==='任务成功'&&
        entries.some(entry=>entry.querySelector('summary')?.textContent==='终端已开始输出')&&
        document.querySelector('#tree [data-elapsed-for]')?.textContent?.includes('已运行')===true;
    },null,{timeout:6500});
    step='会话上下文使用量';
    if(!followup)await page.waitForFunction(()=>document.querySelector('#tree [data-elapsed-for]')?.textContent?.includes('104/16384 tokens')===true,null);
    if(!followup){
      step='确认 Agent 上报金额';
      await page.waitForFunction(()=>document.querySelector('#pulse')?.textContent?.includes('$0.42，非账单')===true,null);
      step='打开费用阈值表单';
      await loc('#spend-settings').click();
      await loc('#spend-value').fill('0.42');
      step='提交费用阈值';
      await loc('#spend-save').click();
      await page.waitForFunction(()=>document.querySelector('#spend-feedback')?.textContent==='已保存。',null);
      await loc('#spend-dialog form[method=dialog] button').click();
      step='脉搏条显示暂停';
      await page.waitForFunction(()=>document.querySelector('#pulse')?.textContent?.includes('暂停启动新任务')===true,null);
    }
    step='主动打开 Worker 前不请求或显示执行内容';
    const preview=await page.evaluate(()=>{
      const evidence=document.querySelector<HTMLDetailsElement>('#worker-evidence');
      return evidence?.open===false&&document.querySelector('#output')?.textContent===''&&
        !document.querySelector('.task-main #tool-summary')&&document.querySelector('#tool-summary li')===null;
    });
    if(!preview||outputStreamObserved||outputDetailObserved)throw Error();
    await loc('#worker-details-open').click();
    await page.waitForFunction(()=>['fixture output','firstsecond'].includes(document.querySelector('#output')?.textContent??''),null);
    if(!followup){
      step='展开工具操作摘要';
      await loc('#tool-summary summary').click();
      await page.waitForFunction(()=>{
        const items=[...document.querySelectorAll('#tool-summary li')].map(node=>node.textContent);
        return items.length===2&&items.includes('检索 · 完成 1 次')&&items.includes('读取 · 失败 1 次');
      },null);
    }
    step='时间线联动终端';
    await loc('#timeline-list summary:has-text("终端已开始输出")').click();
    await page.waitForFunction(()=>document.querySelector('#timeline-list details[open] a')?.getAttribute('href')==='#output',null);
    const isolated=await page.evaluate(()=>{
      const token=document.querySelector<HTMLInputElement>('#token');
      const approval=document.querySelector<HTMLElement>('#read-actions');
      return token?.value===''&&approval?.hidden===true&&['fixture output','firstsecond'].includes(document.querySelector('#output')?.textContent??'')&&
        localStorage.length===0&&sessionStorage.length===0;
    });
    if(!isolated||blocked||!outputStreamObserved)throw Error();
    step='关闭 Worker 详情后清除执行内容';
    await loc('#worker-evidence > summary').click();
    await page.waitForFunction(()=>document.querySelector('#output')?.textContent===''&&
      document.querySelector('#tool-summary li')===null,null);
    if(!followup){
      step='达到阈值时保留审批但不启动新任务';
      await loc('#task-mode').press('Home');
      await loc('#prompt').fill('synthetic spend threshold task');
      await loc('#submit-button').click();
      await page.waitForFunction(()=>document.querySelector('#phase')?.textContent==='等待审批',null);
      await loc('#start').click();
      await page.waitForFunction(()=>document.querySelector('#phase')?.textContent==='已审批，因达到上报费用阈值暂停启动',null);
      await page.waitForFunction(()=>document.querySelector('[data-lane="running"] button')?.textContent?.includes('已审批，暂停启动')===true,null);
      await loc('#cancel').click();
      await page.waitForFunction(()=>document.querySelector('#phase')?.textContent==='已取消',null);
      await loc('#spend-settings').click();
      step='重开费用阈值表单';
      await page.waitForFunction(()=>document.querySelector<HTMLInputElement>('#spend-value')?.value==='0.42',null);
      step='清空费用阈值';
      await loc('#spend-value').fill('');
      await loc('#spend-save').click();
      await page.waitForFunction(()=>document.querySelector('#spend-feedback')?.textContent==='已保存。',null);
      await loc('#spend-dialog form[method=dialog] button').click();
    }
    console.log(JSON.stringify({v:1,chromium:browser.version(),backend:'production-sqlite-synthetic-acp-loopback',
      productionWeb:true,attentionInbox:true,taskApproval:true,readApproval:!followup,liveFollowup:followup,annotationFollowup:annotationMode,output:true,liveOutput:true,terminal:true,collapsedTimeline:true,explicitWorkerEvidence:true,toolActivity:!followup,contextUsage:!followup,reportedSpend:!followup,reportedSpendLimit:!followup,queuedUnderSpendLimit:!followup,preferencesReloaded:!followup,realAgent:false}));
  }catch{throw Error('生产浏览器验收未通过：'+step+'。未输出令牌、地址或浏览器日志。');}
  finally{
    await browser?.close().catch(()=>{});
    if(server)await server.close();
    else await runtime?.close();
    db.close();
  }
}

async function proof(){
  const argv=process.argv.slice(2);
  if(argv.length===1&&argv[0]==='--help'){console.log(usage);return;}
  const acpChoice=argv.length===6&&argv[5]==='--synthetic-acp-choice';
  const synthetic=acpChoice||argv.length===6&&argv[5]==='--synthetic-acp';
  const overlap=argv.length===6&&argv[5]==='--synthetic-overlap';
  const agentChat=argv.length===6&&argv[5]==='--agent-chat';
  const productionAnnotation=argv.length===6&&argv[5]==='--production-annotation';
  const productionFollowup=productionAnnotation||argv.length===6&&argv[5]==='--production-followup';
  const productionPlan=argv.length===6&&argv[5]==='--production-plan';
  const productionArtifact=argv.length===6&&argv[5]==='--production-artifact';
  const productionChat=argv.length===6&&argv[5]==='--production-chat';
  const production=productionFollowup||productionPlan||productionArtifact||productionChat||argv.length===6&&argv[5]==='--production-runtime';
  if((argv.length!==5&&!agentChat&&!synthetic&&!overlap&&!production)||argv[0]!=='--isolated-runner'||argv[1]!=='--playwright-root'||argv[3]!=='--browser'||
    !safePath(argv[2])||!safePath(argv[4]))throw Error(usage);
  if(process.platform!=='linux')throw Error('请使用已授权的独立 Linux 浏览器测试环境。');
  if(process.getuid?.()===0)throw Error('验收需使用保留 Chromium 沙箱的非 root 运行用户。');
  const binary=await realpath(argv[4]).catch(()=>undefined);
  if(!binary||binary!==argv[4]||!(await lstat(binary)).isFile())throw Error('未找到已安装的 Chromium 规范绝对路径。');
  await access(binary,constants.X_OK).catch(()=>{throw Error('指定 Chromium 不可执行。');});
  const dependencyRoot=await realpath(argv[2]).catch(()=>undefined);
  if(!dependencyRoot||dependencyRoot!==argv[2]||!(await lstat(dependencyRoot)).isDirectory())
    throw Error('未找到已核对的独立 Playwright 依赖目录。');
  const require=createRequire(join(dependencyRoot,'rundo-visual-proof.cjs'));
  let dependency:{name:string;packageFile:string}|undefined;
  for(const name of ['playwright-core','playwright']){
    try{
      const packageFile=await realpath(require.resolve(name+'/package.json'));
      const manifest=JSON.parse(await readFile(packageFile,'utf8')) as {name?:string;version?:string};
      if(within(dependencyRoot,packageFile)&&manifest.name===name&&manifest.version===version){
        dependency={name,packageFile};break;
      }
    }catch{/* Only a verified local package is accepted. */}
  }
  if(!dependency)throw Error('需要隔离目录中已核对的 Playwright '+version+'，不会安装或联网。');
  const entry=await realpath(require.resolve(dependency.name));
  if(!within(dirname(dependency.packageFile),entry))throw Error('Playwright 入口不在已核对的依赖目录。');
  const playwright=require(entry) as Playwright;
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-web-visual-')));
  const env={PATH:'/usr/bin:/bin',HOME:root,TMPDIR:root,XDG_CONFIG_HOME:root,XDG_CACHE_HOME:root};
  if(synthetic||overlap||production){
    try{if(production)await proveProductionRuntime(playwright,binary,env,root,productionFollowup,productionPlan,productionArtifact,productionAnnotation,productionChat);else if(overlap)await proveSyntheticOverlap(playwright,binary,env);else await proveSyntheticAcp(playwright,binary,env,acpChoice);}
    finally{await rm(root,{recursive:true,force:true});}
    return;
  }
  const demo=fileURLToPath(new URL('../tests/helpers/web-demo.ts',import.meta.url));
  let browser:Browser|undefined;
  const service=spawn(process.execPath,[demo,'--project-sample','--built-web'],{env,cwd:root,stdio:['ignore','pipe','ignore']});
  const finished=new Promise<void>(resolve=>{service.once('exit',()=>resolve());service.once('error',()=>resolve());});
  const controller=new AbortController(),interrupt=()=>{controller.abort();};
  process.once('SIGINT',interrupt);process.once('SIGTERM',interrupt);
  const startup=setTimeout(interrupt,14_000);
  const lines=createInterface({input:service.stdout});
  let web='',tokenFile='',mockThread='',step='Mock 服务启动';
  try{
    const ready=Promise.withResolvers<void>();
    const read= (line:string)=>{
      if(line.length>4096){ready.reject(Error('无效本机演练输出'));return;}
      if(line.startsWith('Web 演练：'))web=line.slice('Web 演练：'.length);
      if(line.startsWith('本次预览令牌文件：'))tokenFile=line.slice('本次预览令牌文件：'.length);
      if(line.startsWith('可查的 Slack 合成线程：'))mockThread=line.slice('可查的 Slack 合成线程：'.length);
      if(web&&tokenFile&&/^CFIXTURE:[0-9]+\.000001$/.test(mockThread))ready.resolve();
    };
    lines.on('line',read);
    await Promise.race([ready.promise,finished.then(()=>{throw Error('服务退出');}),
      new Promise<never>((_,reject)=>controller.signal.addEventListener('abort',()=>reject(Error('未启动')),{once:true}))]);
    clearTimeout(startup);
    if(!/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}\/__test\/workspace$/.test(web)||!safePath(tokenFile)||
      !within(root,await realpath(tokenFile))||(await lstat(tokenFile)).size!==65)throw Error('不是隔离回环演练');
    const token=(await readFile(tokenFile,'utf8')).trim(),origin=new URL(web).origin;
    if(!/^[a-f0-9]{64}$/.test(token))throw Error('无效模拟令牌');
    step='Chromium 沙箱启动';
    browser=await playwright.chromium.launch({
      executablePath:binary,headless:true,chromiumSandbox:true,timeout:12000,env,
      args:['--no-proxy-server','--disable-background-networking','--disable-sync','--no-first-run'],
    });
    const context=await browser.newContext({viewport:{width:1440,height:900},serviceWorkers:'block',acceptDownloads:false});
    let denied=false,historicalFixture=false,historicalReads=0,historicalWrites=0,chatCancellation=0;
    await context.route('**/*',route=>{
      const request=route.request(),url=new URL(request.url());
      if(url.origin!==origin){denied=true;return route.abort();}
      if(agentChat&&url.pathname.endsWith('/cancel'))chatCancellation++;
      if(historicalFixture&&/^\/v1\/mock\/schedule/.test(url.pathname)){
        if(request.method()!=='GET'||url.pathname!=='/v1/mock/schedule-snapshots'||url.search){
          historicalWrites++;return route.abort();
        }
        historicalReads++;
        return route.fulfill({status:200,json:{v:1,mockOnly:true,readOnly:true,executable:false,hasMore:false,snapshots:[
          {id:'220a9680-9a46-4f41-8818-4ac62e09aa97',mode:'observe',state:'scheduled',issuedRuns:0,maxRuns:2,expired:true},
        ]}});
      }
      if(historicalFixture&&url.pathname==='/v1/mock/capabilities'&&request.method()==='GET')
        return route.fulfill({status:200,json:{mode:'mock-only',realProviders:false,storage:'postgres',local:{schedules:false,scheduleSnapshots:true}}});
      return route.continue();
    });
    const page=await context.newPage(),loc=(selector:string)=>page.locator(selector);
    page.setDefaultTimeout(5_000);
    let expectPlanConfirmation=false,unexpectedDialog=false;
    page.on('dialog',dialog=>{
      if(expectPlanConfirmation&&dialog.type()==='confirm'&&dialog.message()==='确认已经查看这个版本？只提交本机 Mock 任务。'){
        expectPlanConfirmation=false;void dialog.accept().catch(()=>{unexpectedDialog=true;});
      }else{unexpectedDialog=true;void dialog.dismiss().catch(()=>{});}
    });
    const until=<A,>(check:(arg:A)=>boolean,arg:A)=>page.waitForFunction(check,arg,{timeout:5_000});
    const enabled=(selector:string)=>until(s=>{
      const node=document.querySelector<HTMLButtonElement>(s);
      return Boolean(node&&!node.disabled);
    },selector);
    const contains=(selector:string,text:string)=>until(input=>
      (document.querySelector(input.selector)?.textContent??'').includes(input.text),{selector,text});
    if(agentChat){
      step='默认聊天入口、键盘发送和审批';
      if(!(await page.goto(origin+'/'))?.ok()||page.url()!==origin+'/chat')throw Error();
      await until(()=>!document.querySelector('.workspace-grid')&&document.querySelector('a.workspace-link')?.getAttribute('href')==='/__test/workspace',null);
      await loc('#chat-token').fill(token);await loc('#chat-connect button').click();
      await loc('#chat-message').fill('为什么需要审批？');await loc('#chat-message').press('Enter');
      await contains('#chat-thread','查状态和用法不会创建任务');
      await until(()=>!document.querySelector('#chat-thread button'),null);
      await loc('#chat-message').fill('聊天任务甲 <b>仅为文本</b>');await loc('#chat-send').click();
      await contains('#chat-thread','正在等待你确认执行');
      await until(()=>!document.querySelector('#chat-thread b'),null);
      await loc('#chat-thread button:has-text("批准执行")').click();
      await contains('#chat-status','已记录批准');
      step='新对话不取消原任务';
      await loc('#chat-new').click();
      await loc('#chat-message').fill('聊天任务乙');
      await loc('#chat-message').press('Shift+Enter');
      await until(()=>document.querySelector<HTMLTextAreaElement>('#chat-message')?.value.endsWith('\n')===true,null);
      await loc('#chat-send').click();
      await contains('#chat-thread','聊天任务乙');
      await loc('#chat-activity').click();
      await loc('#chat-activity-rows .item[data-state=history]').click();
      await contains('#chat-inspector','模拟完成，无真实代码变更');
      await contains('#chat-thread','聊天任务乙');
      step='重连可找回任务，窄屏容纳聊天，并清除令牌';
      await page.goto(origin+'/chat');
      await loc('#chat-token').fill(token);await loc('#chat-connect button').click();
      await loc('#chat-activity').click();
      await contains('#chat-activity-rows','已完成');
      await loc('#chat-feed [data-close]').click();
      await page.setViewportSize({width:375,height:740});
      await until(()=>document.documentElement.scrollWidth<=innerWidth&&localStorage.length===0&&sessionStorage.length===0,null);
      await loc('#chat-show-rail').click();await loc('#chat-lock').click();
      await until(()=>document.querySelector('#chat-activity-rows')?.textContent===''&&document.querySelector('#chat-facts')?.textContent===''&&document.querySelector('#chat-thread')?.textContent==='',null);
      if(denied||chatCancellation!==0)throw Error('意外网络或取消请求');
      console.log(JSON.stringify({v:1,chromium:browser.version(),backend:'sqlite-mock-loopback',chatDefault:true,approvedInChat:true,
        newChatNeverCancels:true,taskRecoveredAfterReload:true,keyboardAndMobile:true,credentialsNotStored:true,realAgent:false}));
      return;
    }
    step='构建版布局和授权';
    if(!(await page.goto(web))?.ok()||page.url()!==web)throw Error('未连接同机预览');
    await until(()=>Boolean(document.querySelector('main.rundo-web-built')),null);
    await until(()=>getComputedStyle(document.querySelector('.workspace-grid')!).gridTemplateColumns.split(' ').length===3,null);
    await loc('#web-token').fill(token);
    await loc('#unlock-form button:not(#lock)').click();
    await contains('#web-pulse','本机 Mock 已连接');
    step='真实键盘引用和焦点';
    await loc('#web-project').fill('demo-project');
    await loc('#web-prompt').press('Alt+ArrowDown');
    await contains('#agent-picks','demo-agent');
    await contains('#project-artifact-picks','capsule.txt');
    await until(()=>document.activeElement?.id==='mention-close',null);
    await loc('#mention-close').press('Escape');
    await until(()=>document.activeElement?.id==='web-prompt'&&Boolean(document.querySelector('#mention-picker')?.hasAttribute('hidden')),null);
    step='已登记 Agent 声明不是认证；离开分区清空';
    await loc('#settings-open').click();
    await enabled('#catalog-read');await loc('#catalog-read').press('Enter');
    await contains('#catalog-output','demo-agent');
    await contains('#catalog-output','API 密钥（不接收凭据）');
    await until(()=>{
      const output=document.querySelector('#catalog-output');
      return Boolean(output&&!output.querySelector('a,input,form,button')&&
        !/DEMO_KEY_NAME|example\.invalid|never-dispatched/.test(output.textContent??''));
    },null);
    await loc('#settings-show-nodes').press('Enter');await loc('#settings-show-providers').press('Enter');
    await until(()=>document.querySelector('#catalog-output')?.textContent==='',null);
    await loc('#settings-close').click();
    step='只读工作区别名可键盘核对并在离开分区时清除';
    await loc('#settings-open').click();await loc('#settings-show-nodes').click();
    await enabled('#settings-workspace-read');await loc('#settings-workspace-read').press('Enter');
    await until(()=>document.querySelector('#settings-workspace-output')?.textContent==='demo-workspace：可用',null);
    await loc('#settings-show-orchestration').press('Enter');await loc('#settings-show-nodes').press('Enter');
    await until(()=>document.querySelector('#settings-workspace-output')?.textContent==='',null);
    await loc('#settings-close').click();
    step='只读模拟原线程只展示该线程回执，离开与锁定清除';
    await loc('#settings-open').click();await loc('#settings-show-nodes').click();
    await loc('#thread-preview-id').fill(mockThread);
    await enabled('#thread-preview-submit');await loc('#thread-preview-submit').press('Enter');
    await until(()=>document.querySelectorAll('#thread-preview-output section[aria-label="待审批"] li').length===1&&
      !document.querySelector('#thread-preview-output a,#thread-preview-output button'),null);
    await loc('#settings-show-safety').press('Enter');await loc('#settings-show-nodes').press('Enter');
    await until(()=>document.querySelector('#thread-preview-output')?.textContent==='',null);
    await enabled('#thread-preview-submit');await loc('#thread-preview-submit').press('Enter');
    await contains('#thread-preview-output','待审批');
    await loc('#settings-lock').click();
    await until(()=>document.querySelector('#thread-preview-output')?.textContent==='',null);
    await loc('#web-token').fill(token);await loc('#unlock-form button:not(#lock)').click();
    await contains('#web-pulse','本机 Mock 已连接');
    step='模拟配对节点清单只显示有限状态';
    await loc('#settings-open').click();await loc('#settings-show-nodes').click();
    await enabled('#pair-nodes-read');await loc('#pair-nodes-read').press('Enter');
    await contains('#pair-nodes-status','暂无已配对节点');
    await loc('#pair-node').fill('browser-demo-node');
    await enabled('#pair-issue');await loc('#pair-issue').click();
    await contains('#pair-issued','本次模拟码：');
    const syntheticCode=await page.evaluate(()=>document.querySelector('#pair-issued')?.textContent?.match(/[0-9]{6}$/)?.[0]);
    if(!syntheticCode)throw Error('未生成隔离模拟配对码');
    await loc('#pair-code').fill(syntheticCode);await loc('#pair-redeem').click();
    await contains('#settings-feedback','模拟配对已完成');
    await enabled('#pair-nodes-read');await loc('#pair-nodes-read').press('Enter');
    await until(()=>document.querySelector('#pair-nodes-list')?.textContent==='browser-demo-node · 未连接',null);
    await loc('#settings-show-safety').press('Enter');await loc('#settings-show-nodes').press('Enter');
    await until(()=>document.querySelector('#pair-nodes-list')?.textContent===''&&
      document.querySelector('#pair-nodes-status')?.textContent==='',null);
    step='锁定后清除已加载的模拟节点';
    await enabled('#pair-nodes-read');await loc('#pair-nodes-read').press('Enter');
    await contains('#pair-nodes-list','browser-demo-node');
    await loc('#settings-lock').click();
    await until(()=>document.querySelector('#pair-nodes-list')?.textContent===''&&
      document.querySelector('#pair-nodes-status')?.textContent===''&&
      document.querySelector<HTMLButtonElement>('#pair-nodes-read')?.disabled===true,null);
    await loc('#web-token').fill(token);
    await loc('#unlock-form button:not(#lock)').click();
    await contains('#web-pulse','本机 Mock 已连接');
    step='键盘选择新草稿默认分派，保留正在编辑的草稿';
    await loc('#web-prompt').fill('synthetic draft to preserve');
    await loc('#settings-open').click();await loc('#settings-show-orchestration').click();
    await enabled('#composer-default-read');await loc('#composer-default-read').click();
    await contains('#composer-default-current','已保存：普通 Mock');
    await loc('#composer-default-mode').press('ArrowDown');
    await until(()=>document.querySelector<HTMLSelectElement>('#composer-default-mode')?.value==='direct',null);
    await enabled('#composer-default-save');await loc('#composer-default-save').click();
    await contains('#composer-default-current','已保存：直连 Mock');
    await contains('#settings-feedback','当前草稿未改动');
    step='读取后明确保存新任务树深度';
    await loc('#depth-read').click();
    await contains('#depth-current','最多 2 层');
    await enabled('#depth-value');
    await loc('#depth-value').press('ArrowDown');
    await enabled('#depth-save');await loc('#depth-save').click();
    await contains('#depth-current','最多 1 层');
    step='核对模板池非空后保存新草案模板';
    await loc('#step-pool-read').click();
    await contains('#step-pool-current','3 个 Mock 模板');
    for(const choice of ['inspect','check','prepare'])await loc('#step-pool-'+choice).press('Space');
    await until(()=>document.querySelector<HTMLButtonElement>('#step-pool-save')?.disabled===true,null);
    await loc('#step-pool-prepare').press('Space');
    await enabled('#step-pool-save');await loc('#step-pool-save').click();
    await contains('#step-pool-current','1 个 Mock 模板');
    await loc('#settings-close').click();
    await until(()=>document.querySelector<HTMLTextAreaElement>('#web-prompt')?.value==='synthetic draft to preserve'&&
      document.querySelector<HTMLSelectElement>('#web-mode')?.value==='manual',null);
    await loc('#web-prompt').fill('');
    step='待确认计划及 Mock 审批';
    await contains('#web-inbox','查看待确认计划');
    // Target by the action label, not the first arbitrary inbox card.
    await loc('#web-inbox button:has-text("查看待确认计划")').first().click();
    await enabled('#plan-confirm');
    await until(()=>{
      const old=[...document.querySelectorAll<HTMLInputElement>('#plan-steps input[type=checkbox]')];
      return old.length===3&&old.every(choice=>!choice.disabled);
    },null);
    expectPlanConfirmation=true;
    await loc('#plan-confirm').click();
    await enabled('#plan-open-root');
    await loc('#plan-open-root').click();
    await enabled('#approve');
    await contains('#web-output','pending');
    step='保存审批设置，不改变原任务的待审批状态';
    await loc('#settings-open').click();await loc('#settings-show-safety').click();
    await loc('#settings-approval summary').click();await loc('#web-policy-read').click();
    await contains('#web-policy-current','沿用服务器设置');
    await loc('#web-policy-mode').press('ArrowDown');
    await until(()=>document.querySelector<HTMLSelectElement>('#web-policy-mode')?.value==='strict',null);
    await enabled('#web-policy-save');await loc('#web-policy-save').click();
    await contains('#web-policy-current','每个新任务都要审批');
    await contains('#settings-feedback','只影响以后提交');
    step='保存新任务动作配额与错误保护';
    await loc('#action-limit-read').click();
    await contains('#action-limit-current','最多 30 个');
    await loc('#action-limit-value').fill('31');
    await until(()=>document.querySelector<HTMLButtonElement>('#action-limit-save')?.disabled===true,null);
    await loc('#action-limit-value').fill('2.5');
    await until(()=>document.querySelector<HTMLButtonElement>('#action-limit-save')?.disabled===true,null);
    await loc('#action-limit-value').fill('2');
    await enabled('#action-limit-save');await loc('#action-limit-save').click();
    await contains('#action-limit-current','最多 2 个');
    await loc('#watchdog-read').click();await contains('#watchdog-current','当前未开启');
    await loc('#watchdog-value').press('Space');
    await enabled('#watchdog-save');await loc('#watchdog-save').click();
    await contains('#watchdog-current','当前已开启 Mock 连续错误保护');
    step='模拟额度的零值与独立清除';
    await loc('#mock-budget-read').click();await contains('#mock-budget-output','模拟点数');
    await loc('#mock-budget-limit').fill('1001');
    await until(()=>document.querySelector<HTMLButtonElement>('#mock-budget-save')?.disabled===true,null);
    await loc('#mock-budget-limit').fill('20');await enabled('#mock-budget-save');await loc('#mock-budget-save').click();
    await contains('#mock-budget-output','"上限": 20');
    await loc('#mock-budget-limit').fill('');
    await until(()=>document.querySelector<HTMLButtonElement>('#mock-budget-save')?.disabled===true,null);
    await contains('#mock-budget-output','"上限": 20');
    await loc('#mock-budget-limit').fill('0');await enabled('#mock-budget-save');await loc('#mock-budget-save').click();
    await contains('#mock-budget-output','"上限": 0');
    await enabled('#mock-budget-clear');await loc('#mock-budget-clear').click();
    await contains('#mock-budget-output','"上限": null');
    await loc('#settings-close').click();
    await until(()=>document.querySelector('#mock-budget-output')?.textContent==='',null);
    await loc('#refresh').click();await contains('#web-status','已读取状态。');
    await contains('#web-task-context','/ 30');
    await contains('#web-output','pending');await enabled('#approve');
    await loc('#approve').click();
    await contains('#web-output','approved');
    step='Mock 执行记录';
    await loc('#canvas-tab-execution').click();
    await contains('#execution-records','已批准');
    await enabled('#execution-follow');
    await loc('#execution-follow').click();
    await contains('#execution-records','已完成');
    await contains('#execution-status','节点已结束');
    await until(()=>document.querySelector<HTMLElement>('#session-model-panel')?.hidden===true,null);
    step='任务时间线的键盘焦点与同任务回放';
    const timelineSummary='#web-timeline > details:first-child > summary';
    await loc(timelineSummary).press('Enter');
    await until(selector=>{
      const summary=document.querySelector(selector);
      return summary===document.activeElement&&summary?.parentElement?.hasAttribute('open')===true;
    },timelineSummary);
    // Exercise the normal refresh without moving keyboard focus to its button.
    const dispatched=await page.evaluate(()=>{
      const refresh=document.querySelector<HTMLButtonElement>('#refresh');
      if(!refresh||refresh.disabled)return false;
      refresh.click();
      return refresh.disabled;
    });
    if(!dispatched)throw Error('本机状态刷新未启动');
    await enabled('#refresh');
    await until(selector=>{
      const summary=document.querySelector(selector);
      return summary===document.activeElement&&summary?.parentElement?.hasAttribute('open')===true;
    },timelineSummary);
    step='任务来源、审批与结果的只读追溯';
    await enabled('#task-provenance-read');
    await loc('#task-provenance-read').click();
    await contains('#task-provenance-source','Web · 已确认计划');
    await contains('#task-provenance-approval','已批准');
    await contains('#task-provenance-execution','已确认原 Mock 执行');
    await contains('#task-provenance-result','已完成');
    step='所选子任务的独立合成日志';
    const seeded=await seedMockChildLog((path,data)=>fetch(origin+path,{
      method:data?'POST':'GET',body:data?JSON.stringify(data):undefined,redirect:'error',
      headers:{authorization:'Bearer '+token,'content-type':'application/json'},signal:AbortSignal.timeout(3000),
    }),phase=>{step=phase;});
    step='浏览器读取已挂接子任务日志';
    const openTask=async(id:string)=>{
      await loc('#web-id').fill(id);await loc('#find').click();
      await contains('#web-output',id);
    };
    await openTask(seeded.childId);
    await enabled('#child-log-open');
    await loc('#child-log-open').click();
    await contains('#child-log-records','已确认原 Mock 执行');
    await until(marker=>!(document.querySelector('#child-log-records')?.textContent??'').includes(marker),seeded.marker);
    step='浏览器切回根任务后清空日志';
    await openTask(seeded.rootId);
    await until(()=>document.querySelector<HTMLElement>('#child-log')?.hidden===true&&
      document.querySelector('#child-log-records')?.textContent==='',null);
    step='浏览器重新打开子任务日志';
    await openTask(seeded.childId);
    await loc('#child-log-open').click();
    await contains('#child-log-records','已确认原 Mock 执行');
    await until(()=>document.querySelector('#task-provenance-source')?.textContent==='',null);
    await loc('#task-provenance-read').click();
    await contains('#task-provenance-source','命令行 · 子任务');
    step='窄屏布局';
    await page.setViewportSize({width:390,height:860});
    await until(()=>getComputedStyle(document.querySelector('.workspace-grid')!).gridTemplateColumns.split(' ').length===1&&
      document.documentElement.scrollWidth<=innerWidth+1,null);
    step='窄屏设置可读取私有声明';
    await loc('#settings-open').click();await enabled('#catalog-read');await loc('#catalog-read').press('Enter');
    await contains('#catalog-output','demo-agent');
    step='窄屏锁定后清除已显示数据';
    await loc('#settings-lock').click();
    await until(()=>document.querySelector('#catalog-output')?.textContent===''&&
      document.querySelector('#web-output')?.textContent===''&&
      document.querySelector('#execution-records')?.textContent===''&&
      document.querySelector('#web-timeline')?.children.length===0&&
      document.querySelector('#child-log-records')?.textContent===''&&
      document.querySelector('#task-provenance-source')?.textContent===''&&
      document.querySelector('#composer-default-current')?.textContent===''&&
      document.querySelector('#web-policy-current')?.textContent===''&&
      document.querySelector('#depth-current')?.textContent===''&&
      document.querySelector('#step-pool-current')?.textContent===''&&
      document.querySelector('#action-limit-current')?.textContent===''&&
      document.querySelector('#watchdog-current')?.textContent===''&&
      document.querySelector<HTMLButtonElement>('#send')?.disabled===true,null);
    step='SQLite 停止后续巡检不取消已经提交的 Mock 任务';
    await loc('#web-token').fill(token);await loc('#unlock-form button:not(#lock)').click();
    await contains('#web-pulse','本机 Mock 已连接');
    await enabled('#schedule-list');await loc('#schedule-list').press('Enter');
    await enabled('#schedule-save');
    await loc('#schedule-prompt').fill('合成只读巡检，记录保留');
    await loc('#schedule-seconds').fill('5');await loc('#schedule-runs').fill('8');
    await loc('#schedule-save').click();await contains('#web-status','已保存只读定时任务');
    const lastRun='#schedule-items button:has-text("查看上次任务")';
    for(let attempt=0;attempt<8;attempt++){
      await delay(975);
      await enabled('#schedule-list');await loc('#schedule-list').press('Enter');await enabled('#schedule-list');
      if(await page.evaluate(()=>[...document.querySelectorAll('#schedule-items button')].some(b=>b.textContent==='查看上次任务')))break;
    }
    await loc(lastRun).press('Enter');await contains('#web-output','pending');
    const previous=await page.evaluate(()=>document.querySelector<HTMLInputElement>('#web-id')?.value);
    if(!previous||!/^[-a-f0-9]{36}$/.test(previous))throw Error('未打开原模拟任务');
    await loc('#schedule-items button:has-text("停止定时任务")').press('Enter');
    await contains('#web-status','已经提交的任务不受影响');
    await contains('#schedule-items','已停止');
    await loc(lastRun).press('Enter');await contains('#web-output','pending');
    await until(id=>document.querySelector<HTMLInputElement>('#web-id')?.value===id,previous);
    await loc('#lock').click();
    await until(()=>document.querySelector('#schedule-items')?.textContent==='',null);
    step='SQLite 模拟观察提议只呈现文本并允许显式忽略';
    await loc('#web-token').fill(token);await loc('#unlock-form button:not(#lock)').click();
    await contains('#web-pulse','本机 Mock 已连接');
    await enabled('#schedule-list');await loc('#schedule-list').press('Enter');
    await contains('#schedule-observations','暂无待复核');
    await until(()=>Boolean(document.querySelector<HTMLSelectElement>('#schedule-mode')?.value==='readonly'),null);
    await loc('#schedule-mode').press('ArrowDown');
    await until(()=>document.querySelector<HTMLSelectElement>('#schedule-mode')?.value==='observe',null);
    await contains('#schedule-mode-explanation','仅生成供人工复核的 Mock 提议，不执行任务');
    await loc('#schedule-prompt').fill('合成观察提议 <strong>仅为文本</strong>');
    await loc('#schedule-seconds').fill('5');
    await enabled('#schedule-save');await loc('#schedule-save').click();
    await contains('#web-status','只生成提议');
    for(let attempt=0;attempt<8;attempt++){
      await delay(975);
      await enabled('#schedule-list');await loc('#schedule-list').press('Enter');
      await enabled('#schedule-list');
      if(await page.evaluate(()=>Boolean(document.querySelector('#schedule-observations button'))))break;
    }
    await until(()=>{
      const list=document.querySelector('#schedule-observations');
      return Boolean(list?.textContent?.includes('<strong>仅为文本</strong>')&&!list.querySelector('strong')&&
        list.querySelectorAll('button').length===1);
    },null);
    await enabled('#schedule-observations button');await loc('#schedule-observations button').press('Enter');
    await contains('#schedule-observations','暂无待复核');
    await contains('#web-status','已忽略提议，未执行任务');
    await loc('#lock').click();
    await until(()=>document.querySelector('#schedule-observations')?.textContent===''&&
      document.querySelector<HTMLTextAreaElement>('#schedule-prompt')?.value===''&&
      document.querySelector<HTMLSelectElement>('#schedule-mode')?.value==='readonly',null);
    step='虚构 PostgreSQL 巡检只显示历史且不可执行';
    await loc('#web-token').fill(token);await loc('#unlock-form button:not(#lock)').click();
    await contains('#web-pulse','本机 Mock 已连接');
    await until(()=>Boolean(document.querySelector('#schedule-snapshot-panel')?.hasAttribute('hidden')),null);
    historicalFixture=true;
    await enabled('#schedule-list');await loc('#schedule-list').press('Enter');
    await contains('#schedule-snapshot-items','观察 · 快照已过期 · 0/2 次');
    await until(()=>{
      const panel=document.querySelector('#schedule-snapshot-panel');
      return Boolean(panel&&!panel.hasAttribute('hidden')&&panel.textContent?.includes('历史记录，不代表当前正在运行')&&
        !panel.querySelector('a,button,input,form')&&document.querySelector('#schedule-form')?.hasAttribute('hidden')&&
        document.querySelector<HTMLButtonElement>('#schedule-save')?.disabled);
    },null);
    await loc('#lock').click();
    await until(()=>Boolean(document.querySelector('#schedule-snapshot-panel')?.hasAttribute('hidden'))&&
      document.querySelector('#schedule-snapshot-items')?.textContent==='',null);
    historicalFixture=false;
    if(historicalReads!==1||historicalWrites!==0)throw Error('只读巡检快照发生意外请求');
    if(denied||unexpectedDialog||expectPlanConfirmation||controller.signal.aborted)throw Error('验收期间出现非回环请求或中断');
    const browserVersion=browser.version();
    if(!/^\d+(?:\.\d+){1,4}$/.test(browserVersion))throw Error('不支持的浏览器版本');
    console.log(JSON.stringify({v:1,chromium:browserVersion,backend:'sqlite-mock-loopback',
      builtAssets:true,keyboardFocus:true,catalogDeclarationScope:true,workspaceAliasScope:true,pairInventoryScope:true,threadReceiptScope:true,syntheticPgScheduleProjection:true,sqliteObserveReview:true,sqliteScheduleStopScope:true,sqliteScheduleFormScope:true,composerDefaultScope:true,approvalPreferenceScope:true,planPreferenceScope:true,runGuardPreferenceScope:true,budgetPreferenceScope:true,planAndApproval:true,mockExecutionProjection:true,timelineKeyboardScope:true,syntheticChildLog:true,taskProvenance:true,desktopAndMobile:true,lockCleanup:true,
      realAgent:false,manualVisualReview:false}));
  }catch{throw Error('浏览器验收未通过：'+step+'。未输出令牌、地址或浏览器日志。');}
  finally{
    clearTimeout(startup);lines.close();
    process.removeListener('SIGINT',interrupt);process.removeListener('SIGTERM',interrupt);
    await browser?.close().catch(()=>{});
    if(service.exitCode===null&&service.signalCode===null){
      service.kill('SIGTERM');
      const force=setTimeout(()=>service.kill('SIGKILL'),3500);
      try{await finished;}finally{clearTimeout(force);}
    }
    await rm(root,{recursive:true,force:true});
  }
}
try{await proof();}
catch(error){console.error(error instanceof Error?error.message:'浏览器验收失败');process.exitCode=1;}
