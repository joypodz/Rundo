// Browser proof for the real message and approval path, using a deterministic
// text-only ACP process. All examples live in tests/helpers.
import {createRequire} from 'node:module'
import {mkdir} from 'node:fs/promises'
import {join} from 'node:path'
import assert from 'node:assert/strict'
import {withLocalPeers} from '../helpers/runtime-proof/runtime-pair.mjs'
import {turns,literal,tricky,broken} from '../helpers/runtime-proof/dialogue.mjs'

const {RUNDO_BROWSER_TOOL:tool,RUNDO_BROWSER_EXECUTABLE:executablePath,RUNDO_BROWSER_PROOFS:out}=process.env
assert.ok(tool&&executablePath,'Set local browser and Playwright Core')
const {chromium}=createRequire(join(tool,'test.cjs'))('playwright-core')
const browser=await chromium.launch({headless:true,executablePath,chromiumSandbox:true,
  args:['--no-proxy-server','--disable-background-networking','--no-first-run','--disable-sync','--disable-extensions']})
if(out)await mkdir(out,{recursive:true})
try{
  for(const [width,height,theme] of [[1482,1100,'dark'],[1280,840,'light'],[375,812,'dark'],[320,650,'light']]){
    await withLocalPeers(async({origin,token,events,faults})=>{
      const ctx=await browser.newContext({viewport:{width,height},serviceWorkers:'block',locale:'zh-CN',colorScheme:theme})
      const inspect=process.env.RUNDO_ACCESSIBILITY_TOOL&&await import('../helpers/runtime-proof/accessibility.mjs')
        .then(m=>m.inspectAccessibility(ctx,'dialogue',width,theme))
      const page=await ctx.newPage(),l=s=>page.locator(s),button=name=>page.getByRole('button',{name,exact:true})
      const capture=async title=>{
        await page.waitForTimeout(220)
        const fits=await page.evaluate(()=>['html','#chat-stage','#chat-thread','#chat-form','#chat-activities[open]','.reply-block','pre'].every(
          s=>[...document.querySelectorAll(s)].every(node=>!node.offsetWidth||node.scrollWidth<=node.clientWidth+1)))
        assert.equal(fits,true,title+' fits '+width)
        if(inspect)await inspect(l('body'),title)
        if(out)await page.screenshot({path:join(out,title+'-'+width+'.png')})
      }
      page.on('pageerror',e=>faults.push(e.message))
      page.setDefaultTimeout(8000)
      let creates=0,approvals=0,other=0,explicit=false
      await ctx.route('**/*',r=>{
        const req=r.request(),u=new URL(req.url())
        if(u.origin!==origin){faults.push('foreign');return r.abort()}
        if(!explicit&&u.searchParams.has('titles'))faults.push('implicit titles')
        if(req.method()==='POST'){
          if(u.pathname.endsWith('/tasks'))creates++
          else if(u.pathname.endsWith('/approval'))approvals++
          else other++
        }
        return r.continue()
      })
      try{
        await page.addInitScript(()=>{
          window.copied=[]
          Object.defineProperty(navigator,'clipboard',{value:{async writeText(text){window.copied.push(text)}}})
        })
        await page.goto(origin+'/chat')
        await l('#chat-token').fill(token)
        await l('#chat-connect button').click()
        const input=l('#chat-message'),raw=l('#chat-thread .agent>pre').last()
        const approved=[]
        async function exchange([prompt,reply]){
          await input.fill(prompt);await input.press('Enter')
          await button('批准执行').waitFor()
          assert.equal(await l('.approval pre').textContent(),prompt)
          assert.equal(await l('.approval pre *').count(),0)
          assert.equal((await events()).length,approved.length)
          await button('批准执行').click()
          approved.push(prompt)
          await button('认可回复').waitFor()
          assert.equal(await raw.textContent(),reply)
          assert.equal(await l('#chat-thread img,#chat-thread script,#chat-thread a').count(),0)
          assert.deepEqual((await events()).map(e=>e.what),approved)
        }
        for(const turn of turns)await exchange(turn)
        assert.equal(await l('#chat-thread .reply-block').count(),1)
        assert.ok(await l('#chat-thread .reply-bold').count()>=4)
        assert.equal(await l('#chat-thread .reply-code').count(),2)
        const copied=()=>page.evaluate(()=>window.copied)
        assert.deepEqual(await copied(),[])
        await input.focus()
        await capture('conversation')
        if(width<1040)await input.fill('保留当前输入')
        await l('#chat-avatar').click()
        await l('[data-lane=history]').click()
        const rows=l('#chat-activity-rows strong')
        await rows.nth(4).waitFor()
        assert.deepEqual(new Set(await rows.allTextContents()),new Set(turns.map(turn=>Array.from(turn[0].split('\n')[0]).slice(0,42).join(''))))
        explicit=true
        await l('#chat-titles').click()
        await rows.first().filter({hasText:turns.at(-1)[0].slice(0,5)}).waitFor()
        if(width>=1040)await input.focus()
        await capture('conversation-activity')
        if(width>=1040)await input.fill('保留当前输入')
        const visible=await raw.elementHandle()
        await l('#chat-activity-rows .item[aria-current=true]').click()
        await l('#chat-inspector').getByText('定位原消息').waitFor()
        await l('#chat-inspector [data-close]').click()
        await l('#chat-activities').waitFor({state:'hidden'})
        assert.ok(await visible.evaluate(el=>el.isConnected))
        assert.equal(await raw.textContent(),turns.at(-1)[1])
        assert.equal(await input.inputValue(),'保留当前输入')
        assert.equal(await l('#chat-thread article').count(),turns.length)
        await l('#chat-thread .open-prior').nth(2).click()
        await l('#chat-inspector').getByText('查看 Agent 回复').click()
        const detail=l('#chat-inspector-result pre')
        await detail.waitFor()
        assert.equal(await detail.textContent(),turns[2][1])
        assert.equal(await l('#chat-thread article').count(),turns.length)
        assert.equal(await l('#chat-target').isVisible(),false)
        await capture('task-detail')
        await l('#chat-inspector [data-close]').click()
        assert.equal(await input.inputValue(),'保留当前输入')
        assert.equal(await l('#chat-thread article').count(),turns.length)
        assert.equal(await raw.textContent(),turns.at(-1)[1])
        assert.equal(await l('#chat-target').isVisible(),false)
        assert.equal(await l('#chat-thread .open-prior').nth(2).evaluate(el=>document.activeElement===el),true)
        assert.equal(creates,approved.length)
        assert.equal(approvals,approved.length)
        await input.fill('')
        await button('复制代码').click()
        assert.deepEqual(await copied(),[turns[2][1].split('```bash\n')[1].split('\n```')[0]])
        await button('复制回复').click()
        assert.equal((await copied()).at(-1),turns.at(-1)[1])
        await exchange([literal,tricky])
        assert.equal(await raw.locator('.reply-block code').textContent(),'<div id="fixture">只作文字展示</div>')
        await raw.getByRole('button',{name:'复制代码'}).click()
        assert.equal((await copied()).at(-1),'<div id="fixture">只作文字展示</div>')
        await button('复制回复').click()
        assert.equal((await copied()).at(-1),tricky)
        await button('认可回复').click()
        await page.getByText('已记录你的认可',{exact:true}).waitFor()
        assert.equal(await raw.textContent(),tricky)
        await exchange(['核对不完整的例子。',broken])
        assert.equal(await raw.locator('*').count(),0)
        const quote=button('引用回复'),send=l('#chat-send')
        await input.fill('保留已有的内容')
        await quote.click()
        assert.equal(await input.inputValue(),'保留已有的内容')
        await input.fill('')
        await quote.click()
        const excerpt='\n\n引用的回复（仅供参考）\n> '+broken.replaceAll('\n','\n> ')
        assert.equal(await input.inputValue(),excerpt)
        assert.equal(await send.isEnabled(),false)
        await input.press('Enter')
        assert.equal(await input.inputValue(),excerpt)
        assert.equal(creates,approved.length)
        await page.keyboard.insertText('请解释第二行。')
        const question='请解释第二行。'+excerpt
        assert.equal(await input.inputValue(),question)
        assert.equal(await send.isEnabled(),true)
        await send.click()
        await button('批准执行').waitFor()
        assert.equal(await l('.approval pre').textContent(),question)
        assert.equal(await l('.approval pre *').count(),0)
        assert.deepEqual((await events()).map(e=>e.what),approved)
        assert.equal(creates,approved.length+1)
        assert.equal(approvals,approved.length)
        assert.equal(other,1,'only one explicit opinion')
        assert.deepEqual(faults,[])
        console.log(JSON.stringify({width,height,theme,creates,approvals,review:other,pendingQuote:1,copies:(await copied()).length,offsite:0,mainRestored:true}))
      }catch(e){
        if(out)await page.screenshot({path:join(out,'diagnostic-'+width+'.png')}).catch(()=>{})
        throw e
      }finally{await ctx.close()}
    },{dialogue:true})
  }
}finally{await browser.close()}
