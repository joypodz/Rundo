// Local product proof. Supply a browser in a clean profile. No inbound customer
// data, hard-coded owner tokens, remote services, or real Agent processes.
import {source,temp,owner,driver} from '../helpers/runtime-proof/base.mjs'
import {seed} from '../helpers/runtime-proof/seed.mjs'
import {DatabaseSync} from 'node:sqlite'
import {join} from 'node:path'
import {realpath,readFile,mkdir} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {createRequire} from 'node:module'
import assert from 'node:assert/strict'
const {createRuntimeApp}=await source('apps/server/src/runtime/app.ts')
const {enrollLocalRuntime}=await source('apps/server/src/runtime/local-enrollment.ts')
const {listenRuntimeLoopback}=await source('apps/server/src/runtime/loopback.ts')
const {initLocalToken}=await source('packages/protocol/src/local/token.ts')
const {createDevBrowserAccess}=await source('apps/server/src/security/local-acceptance.ts')
const {RUNDO_BROWSER_TOOL:tool,RUNDO_BROWSER_EXECUTABLE:executablePath,RUNDO_BROWSER_PROOFS:shots}=process.env
if(!tool||!executablePath)throw Error('Set RUNDO_BROWSER_TOOL and RUNDO_BROWSER_EXECUTABLE for the local browser proof.')
const {chromium}=createRequire(join(tool,'proof.cjs'))('playwright-core')
const browser=await chromium.launch({executablePath,chromiumSandbox:true,headless:true,
  args:['--no-proxy-server','--disable-background-networking','--no-first-run','--disable-sync','--disable-component-update','--disable-extensions']})
const manifest={schemaVersion:1,id:'studio.review',title:'审查助手',version:'1.0.0',
  page:{description:'归拢本轮评审反馈，逐项核对后再发出修改建议。',checklist:['收集评审意见','确认优先级和负责人','核对需要补充的测试','向团队反馈结果']},
  actions:[
  {id:'prepare',type:'draft',label:'整理反馈',text:'请整理这次评审。',preference:{label:'输出格式',choices:[
    {label:'摘要',suffix:'用三句概括。'},{label:'分组',suffix:'按模块分组。'}]}},
  {id:'see',type:'activity',label:'查看待办',lane:'attention'}]}
async function exercise(dir,width,height,theme){
  const directory=join(dir,'private')
  await initLocalToken(directory)
  const host=await enrollLocalRuntime({directory,owner:owner.actor,tenant:owner.tenant,port:0,agent:{workspace:'demo',root:dir,label:'Local fixture',
    executable:await realpath(process.execPath),args:[fileURLToPath(new URL('../helpers/runtime-proof/hold-peer.mjs',import.meta.url)),dir]}})
  const db=new DatabaseSync(':memory:'),faults=[],devBrowser=createDevBrowserAccess()
  const runtime=createRuntimeApp({db,owner,ownerToken:host.ownerToken,driverId:driver,browserAccess:devBrowser,
    acpOptionSource:host.acpOptionSource,localExecutionAvailable:host.localExecutionAvailable,agentReadiness:host.agentReadiness,
    hooks:{selectedEnrollment:host.selectedEnrollment,bind:host.bind,onText(){},reconcileResult:host.reconcileResult}})
  const listener=await listenRuntimeLoopback(runtime,0,x=>faults.push(x))
  const wire=()=>readFile(join(dir,'wire'),'utf8').catch(()=>'')
  const origin=listener.url
  const context=await browser.newContext({viewport:{width,height},locale:'zh-CN',colorScheme:theme,serviceWorkers:'block'})
  let posts=0,reads=0,streams=0,lostReview=false,reviewWrites=0
  let inputWrites=0,inputChecks=0,templateRequests=0,checks=0
  const releaseTemplate=Promise.withResolvers()
  let installAttempts=0
  const invalidReply=Promise.withResolvers()
  const names=[]
  const inspect=process.env.RUNDO_ACCESSIBILITY_TOOL&&await import('../helpers/runtime-proof/accessibility.mjs')
    .then(m=>m.inspectAccessibility(context,'web',width,theme))
  const page=await context.newPage()
  // No test can read or change the system clipboard.
  await context.addInitScript(()=>{
    const copied=[]
    window.checkedClipboard=copied
    Object.defineProperty(navigator,'clipboard',{value:{async writeText(text){copied.push(text)}}})
  })
  const l=s=>page.locator(s),b=name=>page.getByRole('button',{name,exact:true})
  const shot=async label=>{
    await page.waitForTimeout(205)
    const failures=await page.evaluate(()=>{
      const issues=[],right=document.documentElement.clientWidth
      for(const node of document.querySelectorAll('#chat-badge:not([hidden]),#chat-activity:not([hidden])')){
        if(node.clientHeight>44)issues.push(node.id+' wrapped')
      }
      if(document.documentElement.scrollWidth>right||document.body.scrollWidth>right)issues.push('body')
      for(const s of ['.stage','#chat-sidebar','#chat-form','#chat-activities[open]','#chat-extensions[open]','.sheet[open] .sheet-content','#chat-thread']){
        for(const node of document.querySelectorAll(s)){
          if(node.offsetWidth&&node.scrollWidth>node.clientWidth+1)issues.push(node.id||s)
        }
      }
      for(const node of document.querySelectorAll('button,textarea,summary')){
        if(!node.offsetWidth||getComputedStyle(node).visibility==='hidden'||node.closest('[inert]'))continue
        const rect=node.getBoundingClientRect()
        if(rect.right>right+1||rect.left< -1)issues.push(node.id||node.outerHTML.slice(0,40))
      }
      return issues
    })
    assert.deepEqual(failures,[],label+' overflow '+failures)
    if(inspect)await inspect(l('body'),label)
    if(shots)await page.screenshot({path:join(shots,label+'-'+width+'.png')})
    names.push(label)
  }
  const rail=async()=>{await l('#chat-show-rail').click()}
  const login=async p=>{
    await p.goto(origin+'/chat#rundo-dev='+devBrowser.issue())
    await p.locator('#chat-message').waitFor()
    assert.equal(p.url(),origin+'/chat')
  }
  const collect=p=>{
    p.setDefaultTimeout(6500)
    p.on('pageerror',err=>faults.push(err.message))
    p.on('request',r=>{
      const path=new URL(r.url()).pathname
      if(path==='/v1/runtime/tasks'&&r.method()==='POST')posts++
      if(path.endsWith('/output'))reads++
      if(path.endsWith('/output-stream'))streams++
    })
  }
  collect(page)
  await context.route('**/*',async route=>{
    if(new URL(route.request().url()).origin!==origin){faults.push('foreign');return route.abort()}
    const inputUrl=new URL(route.request().url())
    if(inputUrl.pathname.endsWith('/extensions')&&route.request().method()==='POST'){
      const cmd=route.request().postDataJSON()
      if(cmd.op==='install'&&cmd.manifest.id===manifest.id){
        installAttempts++
        if(installAttempts===1)await invalidReply.promise
      }
      if(cmd.op==='check'){
        checks++
        assert.deepEqual(Object.keys(cmd).sort(),['checked','id','op','revision'])
        if(checks===2){
          // The write commits, only the browser's acknowledgement is lost.
          const response=await route.fetch({maxRedirects:0,headers:{...await route.request().allHeaders(),origin,'sec-fetch-site':'same-origin'}})
          if(response.status()!==200)faults.push('check returned '+response.status())
          return route.abort('failed')
        }
      }
      if(cmd.placement==='task.input'){
        templateRequests++
        assert.deepEqual(Object.keys(cmd).sort(),['action','id','op','placement','revision'])
        assert.equal(cmd.op,'invoke')
        if(templateRequests===1)await releaseTemplate.promise
      }
    }
    if(inputUrl.pathname.endsWith('/followups')){
      if(route.request().method()==='POST'){
        inputWrites++
        // Exercise both sides of a transport fault. Only the second explicit
        // submission reaches durable storage. Neither lookup writes an input.
        if(inputWrites===1)return route.abort('failed')
        const response=await route.fetch({maxRedirects:0,headers:{...await route.request().allHeaders(),origin,'sec-fetch-site':'same-origin'}})
        if(response.status()!==201)faults.push('input write returned '+response.status())
        return route.abort('failed')
      }
      if(inputUrl.searchParams.has('requestId'))inputChecks++
    }
    if(route.request().url().endsWith('/reply-review')){
      reviewWrites++
      if(lostReview){
        lostReview=false
        // Playwright reissues intercepted requests outside the browser. Preserve
        // the verified same-origin metadata of this loopback-only page.
        const response=await route.fetch({maxRedirects:0,headers:{...await route.request().allHeaders(),origin,'sec-fetch-site':'same-origin'}})
        if(response.status()!==200)faults.push('review write returned '+response.status())
        return route.abort('failed')
      }
    }
    return route.continue()
  })
  try{
    const message=l('#chat-message'),actions=l('#chat-commands')
    await login(page)
    await actions.waitFor()
    await shot('home')
    await message.fill('尚未发送的草稿')
    await message.dispatchEvent('keydown',{key:'Enter',isComposing:true,bubbles:true,cancelable:true})
    assert.equal(await message.inputValue(),'尚未发送的草稿')
    assert.equal(await l('#chat-thread article').count(),0)
    await l('#chat-activity').click()
    await page.getByText('暂时不用处理',{exact:true}).waitFor()
    await page.keyboard.press('Escape')
    assert.equal(await message.inputValue(),'尚未发送的草稿')
    await message.fill('')
    await actions.click()
    await l('#chat-browse-extensions').click()
    await l('[data-ext="new"]').click()
    await page.getByLabel('快捷操作名称').fill('检查任务')
    await page.getByLabel('草稿内容').fill('不要执行 <img src=bad>，请只显示文本。')
    await page.getByLabel('也用于补充说明').check()
    await b('添加快捷操作').click()
    const ext=l('#chat-ext-rows')
    await ext.getByText('检查任务',{exact:true}).waitFor()
    await l('[data-ext="new"]').click()
    const jsonEditor=page.getByLabel('扩展清单')
    const broken=structuredClone(manifest)
    broken.actions[0].preference.choices[1].label=broken.actions[0].preference.choices[0].label
    await jsonEditor.fill(JSON.stringify(broken))
    await b('预览清单').click()
    assert.equal(installAttempts,0)
    await b('确认添加').click()
    try{assert.equal(await jsonEditor.isDisabled(),true)}finally{invalidReply.resolve()}
    const warning=l('#chat-ext-status')
    await warning.filter({hasText:'manifest.actions[0].preference.choices'}).waitFor()
    assert.ok((await warning.textContent()).includes('选项名称不能重复'))
    assert.equal(await jsonEditor.isDisabled(),false)
    assert.equal(await jsonEditor.inputValue(),JSON.stringify(broken))
    await jsonEditor.fill(JSON.stringify(manifest))
    assert.equal(await b('确认添加').count(),0)
    await b('预览清单').click()
    await b('确认添加').click()
    const card=ext.locator('section.extension').filter({hasText:'审查助手'})
    await card.getByText('设置与详情').click()
    assert.equal(installAttempts,2)
    await ext.locator('select').selectOption('1')
    await b('保存设置').click()
    await page.getByText('设置已保存。',{exact:true}).waitFor()
    assert.equal(await l('#chat-pages button').count(),0)
    await b('固定到侧栏').click()
    await page.getByText('页面已固定到侧栏。',{exact:true}).waitFor()
    await page.keyboard.press('Escape')
    await rail()
    const pin=b('打开扩展 · 审查助手')
    await pin.waitFor()
    await shot('pinned')
    await pin.click()
    const tick=page.getByLabel('收集评审意见')
    await tick.check()
    await page.getByText('清单已保存。仅供个人记录。',{exact:true}).waitFor()
    assert.equal(await ext.locator('progress').getAttribute('value'),'1')
    await page.keyboard.press('Escape')
    await rail();await pin.click()
    await tick.waitFor()
    assert.ok(await tick.isChecked())
    await shot('page')
    const second=page.getByLabel('确认优先级和负责人')
    await second.check()
    await b('重新读取清单').waitFor()
    assert.equal(await tick.isDisabled(),true)
    assert.equal(await b('填入 · 整理反馈').isDisabled(),true)
    assert.equal(await ext.locator('progress').getAttribute('value'),null)
    await b('重新读取清单').click()
    await second.waitFor()
    assert.ok(await second.isChecked())
    assert.equal(await ext.locator('progress').getAttribute('value'),'2')
    assert.equal(checks,2)
    await b('活动 · 查看待办').click()
    await page.getByText('暂时不用处理',{exact:true}).waitFor()
    await l('#chat-feed [data-close]').click()
    await rail();await pin.click()
    await b('填入 · 整理反馈').click()
    await l('#chat-extensions').waitFor({state:'hidden'})
    const expected='请整理这次评审。\n按模块分组。'
    assert.equal(await message.inputValue(),expected)
    await message.fill('')
    await actions.click()
    await l('#chat-browse-extensions').click()
    await ext.getByText('整理反馈').waitFor()
    await shot('shortcuts')
    await b('整理反馈').click()
    await l('#chat-extensions').waitFor({state:'hidden'})
    assert.equal(await message.inputValue(),expected)
    await actions.click()
    await l('#chat-pins').getByText('检查任务').click()
    assert.equal(await message.inputValue(),expected)
    await message.fill('')
    await actions.click()
    await l('#chat-pins').getByText('整理反馈').click()
    await page.waitForFunction(s=>document.querySelector('#chat-message').value===s,expected)
    await message.fill('')
    await actions.click()
    await l('#chat-pins').getByText('检查任务').click()
    await page.waitForFunction(()=>document.querySelector('#chat-message').value.includes('<img'))
    assert.equal(await l('img').count(),0)
    await message.fill('')
    const other=await context.newPage()
    collect(other);await login(other)
    await other.locator('#chat-commands').click()
    await other.locator('#chat-browse-extensions').click()
    await other.locator('[data-ext="manage"]').click()
    await other.locator('section.extension').filter({hasText:'审查助手'}).getByText('停用').click()
    await other.getByText('已停用。',{exact:true}).waitFor();await other.close()
    await actions.click()
    await l('#chat-pins').getByText('整理反馈').click()
    await l('#chat-status').getByText(/扩展可能已变更/).waitFor()
    assert.equal(await message.inputValue(),'')
    await l('#chat-pins').getByText('整理反馈').waitFor({state:'detached'})
    assert.equal(await l('#chat-pages button').count(),0)
    assert.equal(posts,0);assert.equal(await wire(),'')
    const task='核对本周的迭代计划，标出仍需要确认的事项。'
    await message.fill(task);await l('#chat-send').click()
    await b('批准执行').waitFor()
    assert.equal(await l('#chat-heading').textContent(),task)
    assert.equal(await page.getByRole('heading',{level:1}).textContent(),task)
    await shot('approval')
    assert.equal(posts,1);assert.equal(await wire(),'')
    await b('批准执行').click()
    await l('#chat-thread').getByText('synthetic',{exact:true}).waitFor()
    assert.ok(streams>0)
    await b('活动 · 进行中').waitFor()
    await message.fill('请保留这个草稿。')
    assert.match(await message.getAttribute('placeholder'),/新任务/)
    await b('作为补充').waitFor()
    await shot('stream')
    await b('任务概览 ›').click()
    await l('#chat-facts [data-progress=log]').waitFor()
    await shot('task-overview')
    await l('#chat-facts [data-progress=log]').click()
    await l('#chat-progress-items').getByText(/Agent 已确认接收/).waitFor()
    await l('#chat-progress-items').getByText('等待首段',{exact:true}).waitFor()
    assert.deepEqual(await l('#chat-progress-items dt').allTextContents(),['批准后排队','启动到接收','等待首段'])
    const times=await l('#chat-progress-items dd').allTextContents()
    assert.equal(times.length,3)
    for(const value of times)assert.match(value,/^(?:\d+ 毫秒|\d+\.\d 秒)$/)
    await shot('timeline')
    await l('[data-pane="inputs"]').click()
    await b('带入主输入框草稿').waitFor()
    assert.equal(await l('#chat-input-text').inputValue(),'')
    await b('带入主输入框草稿').click()
    assert.equal(await l('#chat-input-text').inputValue(),'请保留这个草稿。')
    assert.equal(await message.inputValue(),'请保留这个草稿。')
    assert.equal(await l('#chat-input-mode').inputValue(),'queue')
    assert.equal(inputWrites,0)
    await l('#chat-input-text').fill('我改过的补充')
    await b('带入主输入框草稿').click()
    assert.equal(await l('#chat-input-text').inputValue(),'我改过的补充')
    await l('#chat-input-text').fill('')
    await page.keyboard.press('Escape')
    await l('#chat-inspector').waitFor()
    await l('#chat-inspector [data-close]').click()
    await message.fill('多'.repeat(1001))
    assert.equal(await l('#chat-run .supplement').textContent(),'补充说明')
    await l('#chat-run .supplement').click()
    await b('带入主输入框草稿').click()
    await l('#chat-progress-status').getByText(/没有截取内容/).waitFor()
    assert.equal(await l('#chat-input-text').inputValue(),'')
    assert.equal(await message.inputValue(),'多'.repeat(1001))
    await page.keyboard.press('Escape')
    await message.fill('请保留这个草稿。')
    await b('作为补充').click()
    await l('#chat-progress-status').getByText(/原草稿已保留/).waitFor()
    assert.equal(await l('#chat-input-text').inputValue(),'请保留这个草稿。')
    assert.equal(await message.inputValue(),'请保留这个草稿。')
    assert.equal(await l('#chat-input-mode').inputValue(),'queue')
    assert.equal(inputWrites,0)
    await l('#chat-input-text').fill('未提交的补充')
    await page.keyboard.press('Escape')
    await message.fill('另一份草稿')
    await l('#chat-run .supplement').click()
    await l('#chat-input-form').waitFor()
    assert.equal(await l('#chat-input-text').inputValue(),'未提交的补充')
    await l('#chat-input-text').fill('')
    await l('#chat-input-mode').selectOption('steer')
    await page.keyboard.press('Escape')
    await message.fill('请保留这个草稿。')
    assert.equal(await l('#chat-run .supplement').textContent(),'补充说明')
    await l('#chat-run .supplement').click()
    await l('#chat-input-form').waitFor()
    assert.equal(await l('#chat-input-mode').inputValue(),'steer')
    assert.equal(await l('#chat-input-text').inputValue(),'')
    await l('#chat-input-mode').selectOption('queue')
    assert.equal(inputWrites,0)
    await l('#chat-input-extensions summary').click()
    await b('填入 · 检查任务').waitFor()
    assert.equal(await b('填入 · 整理反馈').count(),0)
    await shot('templates')
    const delayed=page.waitForRequest(r=>r.method()==='POST'&&r.url().endsWith('/extensions')&&r.postDataJSON().placement==='task.input')
    await b('填入 · 检查任务').click()
    await delayed
    await l('#chat-input-text').fill('保留刚刚输入的文字')
    releaseTemplate.resolve()
    await l('#chat-progress-status').getByText(/已保留你刚输入的补充说明/).waitFor()
    assert.equal(await l('#chat-input-text').inputValue(),'保留刚刚输入的文字')
    await l('#chat-input-text').fill('')
    await b('填入 · 检查任务').click()
    await page.waitForFunction(()=>document.querySelector('#chat-input-text').value.includes('<img'))
    assert.equal(await l('img').count(),0)
    assert.equal(await l('#chat-input-mode').inputValue(),'queue')
    assert.equal(await message.inputValue(),'请保留这个草稿。')
    await l('#chat-input-extensions summary').click()
    await b('填入 · 检查任务').click()
    await l('#chat-progress-status').getByText(/请先清空文字/).waitFor()
    await l('#chat-input-extensions summary').click()
    assert.equal(templateRequests,2)
    assert.equal(inputWrites,0)
    await l('#chat-input-text').fill('保留里程碑日期。')
    await b('提交核对').click()
    await b('核对上次补充').waitFor()
    await b('保留文字，继续编辑').waitFor()
    const checked=page.waitForResponse(res=>res.request().method()==='GET'&&res.url().includes('/followups?requestId='))
    await b('核对上次补充').click()
    await checked
    assert.equal(inputWrites,1)
    assert.ok(inputChecks>=2)
    page.once('dialog',dialog=>dialog.accept())
    await b('保留文字，继续编辑').click()
    assert.equal(await l('#chat-input-text').inputValue(),'保留里程碑日期。')
    await b('提交核对').click()
    await l('#chat-progress-status').getByText(/已核对这条补充的记录/).waitFor()
    assert.equal(await l('#chat-input-text').inputValue(),'')
    assert.equal(inputWrites,2)
    assert.ok(inputChecks>=3)
    await l('#chat-progress').getByText(/等待审批/).waitFor()
    await shot('followup')
    await page.keyboard.press('Escape')
    await l('#chat-activity').click()
    await l('#chat-activity-rows button.item[data-state="attention"]').first().click()
    await b('核对补充说明').click()
    await l('#chat-progress').getByText(/等待审批/).waitFor()
    assert.equal(await l('#chat-thread .agent>pre').textContent(),'synthetic')
    await l('#chat-progress').getByRole('button',{name:'拒绝',exact:true}).click()
    await l('#chat-progress').getByText(/已拒绝/).waitFor()
    await page.keyboard.press('Escape')
    assert.equal(await message.inputValue(),'请保留这个草稿。')
    await l('#chat-inspector [data-close]').click()
    await l('#chat-activity').click()
    const firstTitle=l('#chat-activity-rows button.item strong').first()
    await firstTitle.waitFor()
    // The task is already visible in this topic. No historical title read is needed.
    assert.match(await firstTitle.textContent(),/核对本周的迭代计划/)
    await b('显示标题').click()
    await firstTitle.filter({hasText:'核对本周的迭代计划'}).waitFor()
    await shot('live')
    await b('隐藏标题').click()
    await firstTitle.filter({hasText:'核对本周的迭代计划'}).waitFor()
    await page.keyboard.press('Escape')
    assert.equal(await message.inputValue(),'请保留这个草稿。')
    await b('请求取消').click()
    await page.getByText('任务已取消。',{exact:true}).waitFor()
    const receipt=await wire()
    assert.equal(receipt.match(/prompt-/g)?.length,1)
    assert.equal(receipt.match(/cancel-/g)?.length,1)
    assert.equal(posts,1)
    await page.reload()
    await message.waitFor()
    const before=[reads,streams]
    await l('#chat-activity').click()
    const items=l('#chat-activity-rows button.item')
    await items.first().click()
    await b('查看 Agent 回复').waitFor()
    assert.equal(await l('#chat-heading').textContent(),'主会话')
    assert.equal(await b('复制回复').count(),0)
    assert.deepEqual([reads,streams],before)
    await b('查看 Agent 回复').click()
    await l('#chat-inspector-result').getByText('synthetic',{exact:true}).waitFor()
    await shot('task-reply')
    assert.equal(await l('#chat-thread article').count(),0)
    assert.equal(posts,1)
    await l('#chat-inspector-back').click()
    await items.first().focus()
    const focused=await items.first().elementHandle()
    seed(db,{pending:98,history:64})
    await l('#chat-badge').getByText('待处理').waitFor({state:'attached'})
    assert.ok(await focused.evaluate(el=>el.isConnected&&document.activeElement===el))
    await l('#chat-refresh').click()
    await l('[data-lane="attention"]').click()
    await page.getByText(/已显示 40 项/).waitFor();assert.equal(await items.count(),40)
    await shot('activity')
    await l('#chat-more').click();await page.getByText(/已显示 80 项/).waitFor()
    const deep=items.nth(66)
    await deep.focus()
    const scroll=await l('#chat-activity-rows').evaluate(el=>el.scrollTop)
    assert.ok(scroll>0)
    await deep.click()
    await l('#chat-inspector').getByRole('button',{name:'核对完整申请'}).waitFor()
    await l('#chat-inspector-back').click()
    assert.equal(await items.count(),80)
    assert.equal(await deep.evaluate(el=>el===document.activeElement),true)
    assert.ok(Math.abs(await l('#chat-activity-rows').evaluate(el=>el.scrollTop)-scroll)<=1)
    await l('#chat-more').click();await page.getByText(/已显示 98 项/).waitFor()
    assert.equal(new Set(await items.allTextContents()).size,98)
    await l('#chat-activity-back').click()
    await l('[data-lane="history"]').click();await l('#chat-more').waitFor()
    await l('#chat-more').click();await page.getByText(/已显示 65 项/).waitFor()
    await l('#chat-feed [data-close]').click()
    await rail();await l('#chat-rail-new').click()
    await message.fill('中文测试 🌊\n'.repeat(180))
    await l('#chat-options').click()
    await l('#chat-permission-pill summary').click()
    await shot('long')
    await page.keyboard.press('Escape')
    assert.equal(await wire(),receipt)
    await message.fill('整理本周要核对的里程碑。')
    await l('#chat-send').click()
    await b('批准执行').click()
    await b('认可回复').waitFor()
    await l('#chat-thread').getByText('执行已完成。',{exact:true}).waitFor()
    await message.fill('为下一步保留这条草稿')
    assert.deepEqual(await page.evaluate(()=>window.checkedClipboard),[])
    await b('复制回复').click()
    await page.getByText('已复制回复',{exact:true}).waitFor()
    assert.deepEqual(await page.evaluate(()=>window.checkedClipboard),[await l('#chat-thread .agent>pre').textContent()])
    assert.equal(reviewWrites,0)
    assert.equal(await b('认可回复').getAttribute('aria-pressed'),'false')
    await b('认可回复').click()
    await page.getByText('已记录你的认可',{exact:true}).waitFor()
    await shot('reply')
    lostReview=true
    await b('需要调整').click()
    await b('重新核对回复').click()
    await page.getByText('已标记，未重新执行',{exact:true}).waitFor()
    assert.equal(await message.inputValue(),'为下一步保留这条草稿')
    assert.equal(await b('需要调整').getAttribute('aria-pressed'),'true')
    assert.equal(reviewWrites,2)
    assert.equal(posts,2)
    await rail();await l('#chat-lock').click()
    await l('#chat-connect').waitFor()
    assert.equal(await message.inputValue(),'')
    assert.equal(await l('#chat-pins button').count(),0)
    assert.equal(await l('#chat-pages button').count(),0)
    assert.equal(await l('#chat-activity-rows button').count(),0)
    assert.equal((await wire()).match(/prompt-/g)?.length,2)
    assert.deepEqual(faults,[])
    assert.equal(inputWrites,2)
    assert.equal(checks,2)
    console.log(JSON.stringify({width,height,theme,states:names,posts,reads,streams,templateRequests,inputWrites,inputChecks,checks,pending:98,history:65}))
  }catch(e){
    if(shots)await page.screenshot({path:join(shots,'diagnostic-'+width+'.png')}).catch(()=>{})
    console.error('UI state',width,names,faults)
    throw e
  }finally{invalidReply.resolve();releaseTemplate.resolve();await context.close();await listener.close();host.close();db.close()}
}
try{
  if(shots)await mkdir(shots,{recursive:true})
  for(const size of [[1440,900,'light'],[320,650,'dark'],[375,768,'light'],[768,780,'dark']])
    await temp(dir=>exercise(dir,...size))
}finally{await browser.close()}
