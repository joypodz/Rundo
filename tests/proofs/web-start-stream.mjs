// Cold starts and short turns. Pause the synthetic peer, then independently
// withhold authenticated detail responses from the foreground page.
import {writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {createRequire} from 'node:module'
import assert from 'node:assert/strict'
import {withLocalPeers} from '../helpers/runtime-proof/runtime-pair.mjs'
import {until} from '../helpers/runtime-proof/base.mjs'

const {RUNDO_BROWSER_TOOL:tool,RUNDO_BROWSER_EXECUTABLE:executablePath}=process.env
if(!tool||!executablePath)throw Error('Provide the local Chrome and Playwright Core paths.')
const {chromium}=createRequire(join(tool,'proof.cjs'))('playwright-core')
const browser=await chromium.launch({headless:true,chromiumSandbox:true,executablePath,
  args:['--no-proxy-server','--disable-background-networking','--no-first-run','--disable-sync','--disable-extensions']})

async function check(mode){
  await withLocalPeers(async({dir,origin,token,faults,events,state})=>{
    const context=await browser.newContext({viewport:{width:1060,height:720},serviceWorkers:'block',locale:'zh-CN'})
    const page=await context.newPage(),l=s=>page.locator(s),button=name=>page.getByRole('button',{name,exact:true})
    const gate=Promise.withResolvers()
    await writeFile(join(dir,'hold'),'')
    let writes=0,streams=0,details=0,reading=0,approving=false,first
    page.on('pageerror',e=>faults.push(e.message))
    page.setDefaultTimeout(6500)
    await context.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url())
      if(url.origin!==origin){faults.push('foreign');return route.abort()}
      if(req.method()==='POST'){
        writes++
        if(url.pathname.endsWith('/approval'))approving=req.postDataJSON().decision==='approve'
      }
      if(url.pathname.endsWith('/output-stream'))streams++
      if(url.pathname.endsWith('/output'))reading++
      if(approving&&req.method()==='GET'&&/\/tasks\/[0-9a-f-]{36}$/.test(url.pathname)){
        if(++details===1){
          await until(async()=>(await events()).some(e=>e.what==='barrier'),'peer handshake')
          const response=await route.fetch()
          first=(await response.json()).task
          if(mode==='early'){
            // Observe the initial phase from the test, but hold the page's
            // detail request until after it has rendered the streamed reply.
            await gate.promise
            return route.continue()
          }
          return route.fulfill({response})
        }
        // The stream may carry visible output. It can never serve as an
        // authorization receipt, a final state or a complete review.
        if(mode==='early')await gate.promise
      }
      return route.continue()
    })
    try{
      await page.goto(origin+'/chat')
      await l('#chat-token').fill(token)
      await l('#chat-connect button').click()
      await l('#chat-message').fill('B')
      await l('#chat-send').click()
      await button('批准执行').waitFor()
      assert.equal(streams+reading,0)
      assert.equal((await events()).length,0)
      if(mode==='reject'){
        await button('拒绝').click()
        await button('批准执行').waitFor({state:'detached'})
        await l('#chat-thread').getByText(/已取消|已拒绝|失败/).first().waitFor()
        assert.equal(streams+reading,0)
      }else{
        await button('批准执行').click()
        await until(()=>!!first,'first authenticated status')
        assert.equal(first.state,'submitting')
        await until(()=>streams>0,'foreground subscription during handshake',2500)
        assert.equal(streams,1)
        assert.equal(reading,0)
        assert.equal(await button('认可回复').count(),0)
        if(mode==='leave'){
          await l('#chat-new').click()
          await l('#chat-message').fill('下一条草稿')
        }
        if(mode==='cancel'){
          await l('#chat-stop').waitFor()
          assert.equal(await l('#chat-send').isVisible(),false)
          await l('#chat-message').press('Enter')
          await l('#chat-stop').evaluate(el=>el.click())
          assert.equal(writes,2)
          await button('请求取消').click()
          await until(()=>writes===3,'stop sent')
          await until(async()=>(await l('#chat-thread').textContent()).includes('已请求停止')||
            (await l('#chat-thread').textContent()).includes('已取消'),'stop persisted')
        }
        await writeFile(join(dir,'release'),'')
        if(mode==='early'){
          await l('#chat-thread .agent>pre').filter({hasText:'synthetic'}).waitFor()
          assert.equal(await button('认可回复').count(),0)
          assert.equal(await button('复制回复').count(),0)
          assert.equal(reading,0)
          await state(first,'succeeded')
          assert.equal(await button('认可回复').count(),0)
          gate.resolve()
          await button('认可回复').waitFor()
          assert.equal(await l('#chat-thread .agent>pre').textContent(),'synthetic')
          assert.equal(reading,1)
        }else if(mode==='leave'){
          await state(first,'succeeded')
          assert.equal(await l('#chat-message').inputValue(),'下一条草稿')
          assert.doesNotMatch(await l('#chat-thread').textContent(),/synthetic/)
          assert.equal(reading,0)
          await l('#chat-activity').click()
          await l('#chat-activity-rows button.item').first().click()
          await button('查看 Agent 回复').waitFor()
          assert.doesNotMatch(await l('#chat-thread').textContent(),/synthetic/)
          await button('查看 Agent 回复').click()
          await l('#chat-inspector-result pre').filter({hasText:'synthetic'}).waitFor()
          assert.equal(await l('#chat-thread article').count(),0)
          await l('#chat-inspector [data-close]').click()
          assert.equal(await l('#chat-message').inputValue(),'下一条草稿')
          assert.equal(await l('#chat-thread article').count(),0)
          const previous=reading
          await l('#chat-activity').click()
          await l('#chat-activity-rows button.item').first().click()
          await button('查看 Agent 回复').waitFor()
          assert.doesNotMatch(await l('#chat-thread').textContent(),/synthetic/)
          assert.equal(reading,previous)
        }else{
          await state(first,'cancelled')
          await l('#chat-thread').getByText('任务已取消。',{exact:true}).waitFor()
          assert.doesNotMatch(await l('#chat-thread').textContent(),/synthetic/)
        }
      }
      assert.equal(writes,mode==='cancel'?3:2)
      const prompts=(await events()).filter(e=>e.what==='prompt-B').length
      assert.equal(prompts,mode==='reject'||mode==='cancel'?0:1)
      assert.deepEqual(faults,[])
      console.log(JSON.stringify({mode,writes,streams,reading,prompts}))
    }finally{gate.resolve();await writeFile(join(dir,'release'),'');await context.close()}
  })
}
try{
  for(const mode of ['early','leave','cancel','reject'])await check(mode)
}finally{await browser.close()}
