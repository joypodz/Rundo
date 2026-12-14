// One visible send button. Verify that automatic lookups, IME input,
// keyboard shortcuts and quick starts never grant permission to execute.
import {createRequire} from 'node:module'
import {mkdir} from 'node:fs/promises'
import {join} from 'node:path'
import assert from 'node:assert/strict'
import {withLocalPeers} from '../helpers/runtime-proof/runtime-pair.mjs'

const {RUNDO_BROWSER_TOOL:tool,RUNDO_BROWSER_EXECUTABLE:executablePath,RUNDO_BROWSER_PROOFS:out}=process.env
assert.ok(tool&&executablePath,'Set the local Playwright Core directory and trusted Chromium binary')
const {chromium}=createRequire(join(tool,'test.cjs'))('playwright-core')
const browser=await chromium.launch({headless:true,executablePath,chromiumSandbox:true,
  args:['--no-proxy-server','--disable-background-networking','--no-first-run','--disable-sync','--disable-extensions']})
if(out)await mkdir(out,{recursive:true})
try{
  for(const [width,height,theme] of [[1440,900,'light'],[375,812,'light'],[320,650,'dark'],[768,920,'dark'],[844,390,'light']]){
    await withLocalPeers(async({origin,token,events,faults})=>{
      const ctx=await browser.newContext({viewport:{width,height},serviceWorkers:'block',locale:'zh-CN',colorScheme:theme})
      const writes=[]
      try{
        const page=await ctx.newPage(),l=s=>page.locator(s)
        let privateReads=0,probes=0
        page.on('pageerror',e=>faults.push(e.message))
        page.setDefaultTimeout(6500)
        await ctx.route('**/*',route=>{
          const r=route.request(),u=new URL(r.url())
          if(u.origin!==origin){faults.push('offsite');return route.abort()}
          if(r.method()!=='GET')writes.push(u.pathname)
          if(u.searchParams.has('titles')||u.pathname.includes('/output'))privateReads++
          if(/\/(acp-options|agent-readiness|model-chat)$/.test(u.pathname))probes++
          return route.continue()
        })
        const capture=async title=>{
          if(!out)return
          await page.screenshot({path:join(out,title+'-'+width+'.png')})
        }
        const input=l('#chat-message'),send=l('#chat-send'),pane=l('#chat-activities')
        const wide=width>=1040&&height>=540
        const check=async()=>{
          assert.equal(await l('#chat-form button[type="submit"]').count(),1)
          assert.equal(await l('#chat-modes,#chat-agent-mode,#chat-local-mode,#chat-delegate').count(),0)
          assert.equal(await send.getAttribute('aria-label'),'发送消息')
          assert.equal(await l('#chat-executor').isVisible(),true)
          assert.equal(await l('#chat-mode').isVisible(),true)
          assert.equal(await l('#chat-model-mode').isVisible(),false)
          const fits=await page.evaluate(()=>{
            const bar=document.querySelector('#chat-form .tools'),box=bar.getBoundingClientRect()
            const text=document.querySelector('#chat-message').getBoundingClientRect()
            const elements=Array.from(bar.querySelectorAll('button')).filter(el=>el.offsetWidth)
            const bounds=elements.map(el=>el.getBoundingClientRect())
            const avatar=document.querySelector('#chat-avatar').getBoundingClientRect()
            const tag=document.querySelector('.tag').getBoundingClientRect()
            const actions=document.querySelector('.header-actions').getBoundingClientRect()
            return (!avatar.width||avatar.left>tag.right&&avatar.right<actions.left)&&
              text.bottom<=box.top&&text.width>=box.width-34&&
              bar.scrollWidth<=bar.clientWidth+1&&bounds.every((r,i)=>r.left>=box.left-1&&r.right<=box.right+1&&
              (!i||r.left>=bounds[i-1].right-1)&&r.top>=box.top&&r.bottom<=box.bottom)&&
              document.documentElement.scrollWidth<=innerWidth
          })
          assert.ok(fits,'toolbar '+width)
        }
        await page.goto(origin+'/chat')
        await l('#chat-token').fill(token)
        await l('#chat-connect button').click()
        await l('#chat-commands').waitFor()
        await check()
        assert.equal(await send.isDisabled(),true)
        await capture('welcome')
        await l('#chat-options').press('Enter')
        await l('#chat-permission-pill summary').press('Enter')
        await l('#chat-permission-pill[open]').waitFor()
        await page.keyboard.press('Escape')
        await page.keyboard.press('Escape')
        assert.equal(await l('#chat-destination[open]').count(),0)
        await l('#chat-commands').click()
        await l('[data-seed]').first().click()
        const text=await input.inputValue()
        assert.ok(text.includes('审查'))
        await check()
        await capture('compose')
        await l('#chat-commands').click()
        await l('[data-seed]').last().click()
        assert.equal(await input.inputValue(),text)
        await input.fill('准备输入')
        for(const extra of [{isComposing:true},{keyCode:229},{repeat:true}])
          await input.dispatchEvent('keydown',{key:'Enter',bubbles:true,cancelable:true,...extra})
        await input.press('Shift+Enter')
        assert.equal(await input.inputValue(),'准备输入\n')
        await l('#chat-activity').click()
        await page.getByText('暂时不用处理',{exact:true}).waitFor()
        assert.equal(await pane.evaluate(el=>el.matches(':modal')),!wide)
        await page.keyboard.press('Escape')
        await pane.waitFor({state:'hidden'})
        assert.equal(await input.inputValue(),'准备输入\n')
        await input.fill('现在有多少任务在跑？')
        await input.press('Enter')
        await l('.local-reply').filter({hasText:'还没有任务记录'}).waitFor()
        await check()
        await capture('local')
        await l('#chat-avatar').click()
        await page.getByText('暂时不用处理',{exact:true}).waitFor()
        if(wide){
          await input.fill('桌面保持可编辑')
          await input.press('End')
          await input.press('!')
          assert.equal(await input.inputValue(),'桌面保持可编辑!')
          assert.equal(await pane.isVisible(),true)
          assert.ok(await page.evaluate(()=>document.querySelector('#chat-form').getBoundingClientRect().right<=
            document.querySelector('#chat-activities').getBoundingClientRect().left))
          await l('#chat-avatar').click()
        }else await page.keyboard.press('Escape')
        await pane.waitFor({state:'hidden'})
        const task='请整理这周的项目进展。'
        await input.fill(task)
        await check()
        assert.deepEqual(writes,[])
        await input.press('Enter')
        const approval=l('#chat-thread details.approval pre')
        await approval.waitFor()
        assert.equal(await approval.textContent(),task)
        assert.equal(await send.isDisabled(),true)
        await page.getByRole('button',{name:'活动 · 待处理',exact:true}).waitFor()
        assert.equal(await l('#chat-badge').isVisible(),width>550)
        await input.fill('批准')
        await send.click()
        await l('.local-reply').filter({hasText:'不会授权'}).waitFor()
        assert.equal(await approval.textContent(),task)
        await input.fill('还没发出的草稿')
        await l('#chat-avatar').click()
        await l('#chat-activity-rows .item[aria-current=true]').waitFor()
        await l('#chat-activities .activity-group').filter({hasText:'待我处理'}).waitFor()
        await l('#chat-activity-rows strong').getByText(task).waitFor()
        await capture('pending')
        assert.equal(privateReads+probes,0)
        assert.deepEqual(await events(),[])
        assert.deepEqual(writes,['/v1/runtime/tasks'])
        await l('#chat-titles').click()
        await l('#chat-activity-rows strong').getByText(task).waitFor()
        await page.setViewportSize(wide?{width:375,height:812}:{width:1280,height:860})
        await pane.waitFor({state:'hidden'})
        await l('#chat-activity').click()
        await l('#chat-activity-rows strong').getByText(task).waitFor()
        assert.equal(await l('#chat-titles').getAttribute('aria-pressed'),'false')
        assert.equal(await pane.evaluate(el=>el.matches(':modal')),wide)
        await page.keyboard.press('Escape')
        await pane.waitFor({state:'hidden'})
        await page.setViewportSize({width,height})
        await l('#chat-show-rail').click()
        await l('#chat-theme').click()
        assert.equal(await page.evaluate(()=>document.documentElement.dataset.theme),theme==='light'?'dark':'light')
        await l('#chat-rail-new').click()
        assert.equal(await input.inputValue(),'还没发出的草稿')
        await check()
        assert.equal(privateReads,1)
        assert.equal(probes,0)
        assert.deepEqual(await events(),[])
        assert.deepEqual(writes,['/v1/runtime/tasks'])
        assert.deepEqual(faults,[])
        console.log(JSON.stringify({width,height,theme,posts:writes.length,automaticPrivateReads:0,explicitTitleReads:privateReads,probes,launches:0}))
      }finally{await ctx.close()}
    })
  }
}finally{await browser.close()}
