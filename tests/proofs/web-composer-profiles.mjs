// Real, same-origin Web client, locked Codex bridge and disposable local peers.
import {createRequire} from 'node:module'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {mkdir,writeFile,readFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {listenRuntimeLoopback} from '../../apps/server/src/runtime/loopback.ts'
import {composerCodex} from '../helpers/runtime-proof/composer-codex.ts'
import {directoryLab} from '../helpers/runtime-proof/directory.ts'
import {until} from '../helpers/runtime-proof/base.mjs'

const {RUNDO_BROWSER_TOOL:tool,RUNDO_BROWSER_EXECUTABLE:executablePath,RUNDO_BROWSER_PROOFS:proofs}=process.env
if(!tool||!executablePath)throw Error('Supply Chromium and Playwright Core paths')
if(proofs)await mkdir(proofs,{recursive:true})
const {chromium}=createRequire(join(tool,'proof.cjs'))('playwright-core')
const browser=await chromium.launch({executablePath,chromiumSandbox:true,headless:true,
  args:['--disable-background-networking','--no-proxy-server','--disable-extensions','--disable-sync']})

async function run(server,width,exercise){
  const listener=await listenRuntimeLoopback(server.runtime)
  const context=await browser.newContext({serviceWorkers:'block',locale:'zh-CN',colorScheme:width>=700?'dark':'light',
    viewport:{width,height:width<500?782:880},hasTouch:width<500})
  const page=await context.newPage(),l=s=>page.locator('#chat-'+s)
  const errors=[],posts=[],buttons=name=>page.getByRole('button',{name,exact:true})
  page.on('pageerror',err=>errors.push(err.message))
  page.setDefaultTimeout(7500)
  await context.route('**/*',route=>{
    const r=route.request(),u=new URL(r.url())
    if(u.origin!==listener.url){errors.push('offsite');return route.abort()}
    if(r.method()==='POST'&&!u.pathname.endsWith('/connect'))posts.push({path:u.pathname,data:r.postDataJSON()})
    return route.continue()
  })
  const capture=async name=>{
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))))
    const errors=await page.evaluate(()=>{
      const visible=[...document.querySelectorAll('.tools,dialog.composer-menu[open],.compose-box,#chat-message')].filter(el=>el.offsetWidth)
      return visible.filter(el=>{
        const {left,right,top,bottom}=el.getBoundingClientRect()
        return left<0||right>innerWidth+1||top<0||bottom>innerHeight+1||el.scrollWidth>el.clientWidth+1
      }).map(el=>[el.id,el.className,el.scrollWidth,el.clientWidth])
    })
    assert.deepEqual(errors,[],name+': '+JSON.stringify(errors))
    if(proofs)await page.screenshot({path:join(proofs,'profile-'+name+'-'+width+'.png')})
  }
  const saved=()=>page.evaluate(()=>Object.fromEntries(Object.entries(localStorage).filter(([k])=>k.startsWith('rundo:composer:'))))
  const send=async text=>{await l('message').fill(text);await l('message').press('Enter')}
  const chooseSecondary=async()=>{
    await buttons('第二个执行器').click()
    await l('acp-models button').first().click()
    await l('acp-efforts input').press('End')
  }
  try{
    await page.goto(listener.url+'/chat#rundo-dev='+server.devBrowser.issue())
    await l('message').waitFor()
    await exercise({page,l,buttons,capture,posts,saved,send,chooseSecondary})
    assert.deepEqual(errors,[])
    console.log(JSON.stringify({width,taskPosts:posts.filter(x=>x.path.endsWith('/tasks')).length,
      approvals:posts.filter(x=>x.path.endsWith('/approval')).length,errors}))
  }catch(error){
    console.error('Screen state',await l('status').textContent(),errors,posts.map(item=>item.path))
    if(proofs)await page.screenshot({path:join(proofs,'failed-'+width+'.png')})
    throw error
  }finally{await context.close();await listener.close()}
}
async function preferences(width){
  const kit=await composerCodex()
  try{
    await run(kit.server,width,async({page,l,buttons,capture,posts,saved,send,chooseSecondary})=>{
      const input=l('message'),executor=l('executor'),mode=l('mode')
      await input.fill('试试不同的配置')
      await capture('default')
      await l('commands').click();await capture('add')
      await page.keyboard.press('Escape')
      await mode.click();await capture('permission')
      assert.equal(await l('full-access').isEnabled(),true)
      await l('approve-on-send').click()
      assert.deepEqual(await kit.methods(),[])
      await executor.click()
      const slider=l('acp-efforts input')
      await slider.waitFor()
      assert.equal(await l('quick-level').innerText(),'中')
      if(width>=700){
        const box=await slider.boundingBox()
        await page.mouse.move(box.x+box.width*.35,box.y+box.height/2)
        await page.mouse.down();await page.mouse.move(box.x+box.width-4,box.y+box.height/2,{steps:10});await page.mouse.up()
      }else await slider.press('End')
      assert.equal(await l('quick-level').innerText(),'超高')
      assert.equal(await l('fast').isEnabled(),true)
      await l('fast').click()
      assert.equal(await l('fast').getAttribute('aria-pressed'),'true')
      await l('fast').click()
      await capture('quick')
      assert.ok(await l('effort-name').evaluate(el=>el.scrollWidth<=el.clientWidth+1),'short reasoning label must stay visible')
      if(width<500)assert.ok((await l('executor-pill').boundingBox()).y+(await l('executor-pill').boundingBox()).height<
        (await l('message').boundingBox()).y,'keep text visible when there is space above the composer')
      await l('effort-reset').click()
      assert.equal(await l('fast').getAttribute('aria-pressed'),'false')
      assert.equal(await l('quick-level').innerText(),'中')
      await l('choose-model').click()
      assert.ok(await l('executor-pill').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
      await l('acp-models button').first().click()
      await l('choose-model').click()
      assert.equal(await l('acp-models [aria-pressed=true]').count(),1)
      await capture('agents')
      await chooseSecondary()
      assert.match(await executor.textContent(),/第二个执行器.*Worker A.*regular/)
      await slider.waitFor();await capture('levels')
      await page.keyboard.press('Escape')
      await mode.click();assert.equal(await l('full-access').isDisabled(),true)
      await l('approve-on-send').click()
      assert.equal(await input.inputValue(),'试试不同的配置')
      for(let i=0;i<2;i++){
        await send('synthetic')
        await page.getByText('fixture selection accepted',{exact:true}).nth(i).waitFor()
        assert.equal(await buttons('批准执行').count(),0)
      }
      const submitted=posts.filter(x=>x.path.endsWith('/tasks')).map(x=>x.data)
      assert.equal(submitted.length,2)
      assert.notEqual(submitted[0].acpChoice.catalogId,submitted[1].acpChoice.catalogId)
      for(const data of submitted){
        assert.equal(data.acpChoice.effort.value,'regular')
        assert.equal(data.agentChoice.id,'other')
      }
      assert.equal((await kit.lab.other()).filter(x=>x.method==='session/prompt').length,2)
      assert.equal((await kit.methods()).includes('turn/start'),false)
      assert.doesNotMatch(JSON.stringify(await saved()),/synthetic|text|Worker A|catalogId|approval|reviewScope|token|fixture selection accepted/)
      await page.reload();await input.waitFor()
      assert.match(await mode.textContent(),/帮我审批/)
      assert.match(await executor.textContent(),/第二个执行器.*fixture\/a.*regular/)
      await send('synthetic')
      await buttons('批准执行').waitFor()
      assert.equal((await kit.lab.other()).filter(x=>x.method==='session/prompt').length,2)
      await buttons('拒绝').click()
      await buttons('拒绝').waitFor({state:'hidden'})
      await executor.click();await l('choose-model').click();await l('worker-model').click()
      await buttons('Codex').click()
      await page.keyboard.press('Escape')
      if(await l('executor-pill').isVisible())await page.keyboard.press('Escape')
      assert.match(await l('task-edit').textContent(),/新任务.*Codex/)
      await mode.click();await l('full-access').click()
      assert.doesNotMatch(JSON.stringify(await saved()),/full/)
      await input.fill('Only a synthetic check')
      await capture('full')
      await input.press('Enter')
      await buttons('确认完全访问并执行').waitFor()
      assert.equal((await kit.methods()).includes('turn/start'),false)
      await buttons('确认完全访问并执行').click()
      await page.getByText('Rundo bridge confirmed',{exact:true}).waitFor()
      assert.equal((await kit.policies())[0].sandbox,'dangerFullAccess')
      assert.match(await mode.textContent(),/帮我审批/)
      await l('commands').click();await l('add-task').click()
      await l('choose-model').click();await buttons('第二个执行器').click();await input.focus()
      await send('synthetic')
      await buttons('批准执行').click()
      await page.getByText('fixture selection accepted',{exact:true}).waitFor()
      assert.match(await l('task-edit').textContent(),/新任务.*Codex/)
      await mode.click();await l('full-access').click();await page.reload();await input.waitFor()
      assert.match(await mode.textContent(),/帮我审批/)
      await l('pick-files').setInputFiles({name:'note.txt',mimeType:'text/plain',buffer:Buffer.from('资料 <img src=bad>')})
      await l('files button').first().waitFor()
      await l('files button').first().click();await l('add-options pre').waitFor();await page.keyboard.press('Escape')
      await page.keyboard.press('Escape')
      assert.equal(await page.locator('#chat-form img').count(),0)
      await input.fill('请参考附件')
      await capture('files')
      await input.press('Enter')
      await buttons('批准执行').waitFor()
      assert.match(await l('current .approval pre').textContent(),/只读参考资料.*\n.*资料 <img src=bad>/)
      assert.equal(await l('files').isVisible(),false)
      assert.doesNotMatch(JSON.stringify(await saved()),/资料|note.txt|full|catalogId/)
      await l('show-rail').click();await l('lock').click()
      assert.deepEqual(await saved(),{})
    })
  }finally{await kit.close()}
}
async function persistent(){
  const lab=await directoryLab(),[peer,,log]=lab.config.agent.args
  const server=await lab.start({...lab.config,agent:{...lab.config.agent,args:[peer,'api-picker',log]}})
  try{
    await run(server,1280,async({page,l,buttons,posts,send,saved,capture})=>{
      await l('message').fill('试试这次任务的持续模式')
      await l('executor').click()
      const selector=buttons('本次任务持续模式')
      await l('acp-efforts input').press('End')
      await selector.click();await selector.click()
      assert.equal(await l('quick-level').innerText(),'高')
      assert.equal(await l('task-chip').isVisible(),false)
      await selector.click()
      assert.equal(await l('quick-level').innerText(),'持续')
      assert.equal(await selector.getAttribute('aria-pressed'),'true')
      assert.equal(await l('acp-efforts input').isDisabled(),true)
      assert.doesNotMatch(JSON.stringify(await saved()),/persistent/)
      await capture('persistent')
      await page.keyboard.press('Escape')
      await send('synthetic')
      await buttons('批准执行').click()
      await page.getByText('fixture selection accepted',{exact:true}).waitFor()
      assert.equal((await lab.primary()).find(x=>x.method==='session/prompt').effort,'persistent')
      assert.doesNotMatch(await l('executor').textContent(),/持续/)
      assert.equal(posts.filter(x=>x.path.endsWith('/tasks')).length,1)
    })
  }finally{await server.close();await lab.close()}
}
async function continuation(){
  const lab=await directoryLab(),peer=fileURLToPath(new URL('../helpers/runtime-proof/hold-peer.mjs',import.meta.url))
  const server=await lab.start({...lab.config,additionalAgents:[{...lab.config.additionalAgents[0],args:[peer,lab.dir]}]})
  try{
    await run(server,390,async({l,page,buttons,posts,send,capture})=>{
      await l('executor').click();await l('choose-model').click();await buttons('第二个执行器').click();await l('message').focus()
      await send('整理发票导出')
      await buttons('批准执行').click()
      const wire=async()=>readFile(join(lab.dir,'wire'),'utf8').catch(()=>'')
      await until(async()=>(await wire()).includes('prompt-整理发票导出'),'missing prompt')
      await l('executor').click();await l('choose-model').click();await buttons('First ACP').click()
      await l('acp-models button').first().click();await l('acp-efforts input').press('End');await page.keyboard.press('Escape')
      await l('commands').click();await l('add-continue').click();await l('add-options button').first().click()
      await l('route').waitFor()
      assert.match(await l('executor').textContent(),/第二个执行器/)
      assert.equal(await l('executor').isDisabled(),true)
      await l('message').fill('再增加日期筛选');await capture('continue');await l('message').press('Enter')
      await buttons('批准这条补充').click()
      await writeFile(join(lab.dir,'release-invoice'),'ok')
      await until(async()=>(await wire()).includes('prompt-再增加日期筛选'),'follow-up missing')
      await writeFile(join(lab.dir,'release-invoice-2'),'ok')
      await page.getByText(/已加入导出条件/).first().waitFor()
      assert.match(await l('executor').textContent(),/First ACP.*Worker A/)
      assert.equal(posts.filter(p=>p.path.endsWith('/tasks')).length,1)
      assert.equal((await lab.primary()).filter(x=>x.method==='session/prompt').length,0)
    })
  }finally{await server.close();await lab.close()}
}
async function command(){
  const kit=await composerCodex(true)
  try{
    await run(kit.server,390,async({page,l,buttons,capture,send,saved})=>{
      await send('Only a synthetic check')
      await buttons('批准执行').click()
      await buttons('查看待审批操作').first().waitFor()
      assert.doesNotMatch(await l('thread').textContent(),/echo synthetic-check|synthetic private tool/)
      await buttons('查看待审批操作').first().click()
      await l('operation-preview pre').waitFor()
      assert.equal(await l('operation-preview pre').textContent(),'echo synthetic-check')
      await capture('operation')
      await page.keyboard.press('Escape')
      await l('operation-preview pre').waitFor({state:'detached'})
      await l('activity').click()
      await l('activity-rows').getByText('有操作待审批').click()
      assert.doesNotMatch(await l('activities').textContent(),/echo synthetic-check|synthetic private tool/)
      await l('inspector').getByText('查看待审批操作').click()
      await buttons('仅允许这一次').click()
      await page.getByText('Rundo bridge confirmed',{exact:true}).waitFor()
      assert.equal((await kit.methods()).filter(s=>s==='decision-accept').length,1)
      assert.doesNotMatch(await page.locator('body').textContent(),/echo synthetic-check|synthetic private tool/)
      assert.doesNotMatch(JSON.stringify(await saved()),/echo synthetic-check|synthetic private tool/)
    })
  }finally{await kit.close()}
}
try{await preferences(1280);await persistent();await preferences(320);await command();await continuation()}finally{await browser.close()}
