// Chrome -> authenticated loopback -> SQLite -> synthetic long-lived ACP.
// No remote models, installed accounts, real messages or provider tools.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {join} from 'node:path'
import {writeFile,mkdir} from 'node:fs/promises'
import {withLocalPeers} from '../helpers/runtime-proof/runtime-pair.mjs'
import {until} from '../helpers/runtime-proof/base.mjs'

const {RUNDO_BROWSER_TOOL:tool,RUNDO_BROWSER_EXECUTABLE:executablePath,RUNDO_BROWSER_PROOFS:proofs}=process.env
if(!tool||!executablePath)throw Error('Supply Chromium and Playwright Core paths')
if(proofs)await mkdir(proofs,{recursive:true})
const {chromium}=createRequire(join(tool,'proof.cjs'))('playwright-core')
const browser=await chromium.launch({headless:true,executablePath,chromiumSandbox:true,
  args:['--no-proxy-server','--disable-background-networking','--no-first-run','--disable-sync','--disable-extensions']})
async function exercise(width,cold){
  await withLocalPeers(async({dir,origin,token,events,seen,faults})=>{
    const context=await browser.newContext({viewport:{width,height:width<500?810:930},serviceWorkers:'block',locale:'zh-CN'})
    const page=await context.newPage()
    const l=s=>page.locator('#chat-'+s)
    const b=name=>page.getByRole('button',{name,exact:true})
    page.setDefaultTimeout(8400)
    const posts=[],errors=[]
    let lost=0,checks=0,slow=false,releasePost
    const release=key=>writeFile(join(dir,'release-'+key),'ok')
    const barrier=new Promise(resolve=>{releasePost=resolve})
    if(cold)await writeFile(join(dir,'hold'),'ok')
    await writeFile(join(dir,'stream-supplement'),'ok')
    page.on('pageerror',err=>errors.push(err.message))
    await context.route('**/*',async route=>{
      const req=route.request(),u=new URL(req.url())
      if(u.origin!==origin){errors.push('foreign');return route.abort()}
      if(req.method()==='POST'){
        posts.push({path:u.pathname,body:req.postDataJSON()})
        if(u.pathname.endsWith('/chat-input')&&!lost){
          lost++
          const receipt=await route.fetch()
          assert.equal(receipt.status(),201)
          slow=true
          await barrier
          return route.abort()
        }
      }else if(u.pathname.endsWith('/followups')&&u.searchParams.has('requestId'))checks++
      return route.continue()
    })
    const shot=async name=>{
      if(proofs)await page.screenshot({path:join(proofs,'routing-'+width+'-'+name+'.png'),animations:'disabled'})
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    }
    try{
      await page.goto(origin+'/chat')
      await l('token').fill(token);await l('connect button').click()
      await l('mode').click();await l('approve-on-send').click()
      const input=l('message'),picker=l('route-task')
      for(const title of ['整理发票导出样表','梳理登录改版清单']){
        await input.fill(title);await input.press('Enter')
        await l('current .you p').filter({hasText:title}).waitFor()
      }
      if(cold)await seen('barrier')
      else await Promise.all([seen('prompt-整理发票导出样表'),seen('prompt-梳理登录改版清单')])
      const ids=await l('thread [data-work]').evaluateAll(nodes=>nodes.map(x=>x.dataset.work))
      assert.equal(ids.length,2)
      await b('继续这件事').click()
      assert.equal(await picker.inputValue(),ids[0])
      await input.fill('还需要红色标记')
      assert.equal(await picker.inputValue(),ids[0])
      await input.fill('')
      await input.fill('继续刚才的任务')
      await picker.waitFor()
      assert.equal(await picker.inputValue(),'')
      await input.press('Enter')
      assert.equal(await input.inputValue(),'继续刚才的任务')
      assert.equal(posts.length,4)
      await picker.selectOption(ids[1]);assert.equal(await picker.inputValue(),ids[1])
      await picker.selectOption('new');assert.equal(await picker.inputValue(),'new')
      await input.fill('')
      const text='发票导出再增加日期筛选'
      await input.fill(text)
      assert.equal(await picker.inputValue(),ids[0])
      await shot('preview')
      assert.equal(await l('send').getAttribute('aria-label'),'提交补充待核对')
      await input.press('Enter')
      await until(()=>slow,'committed proposal before transport loss')
      await input.fill('/status');await input.press('Enter')
      await l('thread .local-reply').waitFor()
      assert.equal(posts.length,5)
      await input.fill('留给下一件事的草稿')
      releasePost()
      await until(()=>checks===1,'same request lookup')
      const supplement=l('thread .chat-input')
      if(cold){
        await supplement.getByText(/已保存，等待原会话接收/).waitFor()
        assert.equal(await b('批准这条补充').count(),0)
        await writeFile(join(dir,'release'),'ok')
      }
      await b('批准这条补充').waitFor()
      assert.equal(await input.inputValue(),'留给下一件事的草稿')
      assert.equal(posts.length,5)
      assert.ok(posts[4].path.endsWith('/'+ids[0]+'/chat-input'))
      assert.equal(posts[4].body.text,text)
      assert.equal(posts[4].body.approvalId,posts[1].body.approvalId)
      assert.equal((await events()).filter(e=>e.what==='prompt-'+text).length,0)
      await shot('approval')
      await b('批准这条补充').click()
      await supplement.getByText(/已批准/).waitFor()
      assert.equal(posts.length,6)
      await release('login')
      await l('current .agent').getByText('已整理登录页改版清单。',{exact:true}).waitFor()
      await release('invoice')
      await seen('prompt-'+text)
      await supplement.getByText('日期筛选',{exact:true}).waitFor()
      assert.deepEqual(await l('thread .agent pre').allTextContents(),['已生成发票导出样表。','已整理登录页改版清单。','日期筛选'])
      await release('invoice-2')
      await supplement.locator('pre').filter({hasText:'日期筛选已加入导出条件。'}).waitFor()
      assert.deepEqual(await l('thread article .you p').allTextContents(),['整理发票导出样表','梳理登录改版清单',text,'/status'])
      assert.deepEqual(await l('thread .agent pre').allTextContents(),['已生成发票导出样表。','已整理登录页改版清单。','日期筛选已加入导出条件。'])
      assert.equal(await input.inputValue(),'留给下一件事的草稿')
      assert.equal(posts.length,6)
      const wire=await events()
      const sessions=wire.filter(e=>e.what.startsWith('routed-invoice')).map(e=>e.what.split('fake-')[1])
      assert.equal(sessions.length,2);assert.equal(new Set(sessions).size,1)
      assert.equal(wire.filter(e=>e.what.startsWith('prompt-')).length,3)
      await shot('delivered')
      await l('thread .open-prior').first().waitFor()
      await input.fill('继续发票导出，补充金额')
      await b('预览引用').waitFor()
      await input.press('Enter')
      assert.match(await input.inputValue(),/继续发票导出，补充金额\n\n引用的回复（仅供参考）\n> 已生成发票导出样表。日期筛选已加入导出条件。/)
      assert.equal(posts.length,6)
      await l('new').click();await l('thread').waitFor({state:'hidden'})
      await input.fill('');await input.fill('发票导出再增加日期筛选')
      assert.equal(await picker.isVisible(),false)
      assert.equal(await l('thread article').count(),0)
      assert.deepEqual([...faults,...errors],[])
      console.log(JSON.stringify({width,cold,created:2,routed:1,lost,checks,posts:posts.length,ordered:true,sameWriter:true}))
    }catch(e){
      console.error({errors,posts:posts.map(p=>p.path),main:(await l('thread').textContent())?.slice(-400),
        status:await l('status').textContent(),route:await l('route').textContent()})
      if(proofs)await page.screenshot({path:join(proofs,'routing-failed.png')})
      throw e
    }finally{releasePost();await context.close()}
  },{sendReview:true})
}
// On the foreground SSE, consecutive identical requests must each have a
// receipt, and an old suggestion cannot become a fresh approved launch.
async function foreground(){
  await withLocalPeers(async({dir,origin,token,events,seen,faults})=>{
    const context=await browser.newContext({viewport:{width:940,height:960},serviceWorkers:'block',locale:'zh-CN'})
    const page=await context.newPage(),l=s=>page.locator('#chat-'+s)
    const b=name=>page.getByRole('button',{name,exact:true})
    const release=key=>writeFile(join(dir,'release-'+key),'ok')
    const requests=[],approved=[]
    let starts=0,hold
    page.setDefaultTimeout(9000)
    page.on('pageerror',err=>faults.push(err.message))
    await context.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url())
      if(url.origin!==origin){faults.push('foreign');return route.abort()}
      if(req.method()==='POST'){
        if(url.pathname.endsWith('/tasks'))starts++
        if(url.pathname.endsWith('/chat-input')){
          requests.push(req.postDataJSON())
          if(hold&&requests.length===3)await hold.promise
        }
        if(url.pathname.endsWith('/approval'))approved.push(url.pathname)
      }
      return route.continue()
    })
    try{
      await writeFile(join(dir,'stream-supplement'),'ok')
      await page.goto(origin+'/chat')
      await l('token').fill(token);await l('connect button').click()
      const input=l('message'),picker=l('route-task'),cards=l('thread .chat-input')
      const type=async text=>{await input.fill(text);await input.press('Enter')}
      const start=async text=>{
        await type(text);await b('批准执行').click()
        await seen('prompt-'+text)
        await l('current .agent').getByText(/正在后台处理/).waitFor()
      }
      await start('整理发票导出样表')
      const id=await l('current').getAttribute('data-work')
      const text='发票导出再增加日期筛选'
      await type(text);await type(text)
      await b('批准这条补充').nth(1).waitFor()
      assert.equal(requests.length,2)
      assert.notEqual(requests[0].requestId,requests[1].requestId)
      await type('/status')
      await l('thread .local-reply').getByText(/另有 2 条补充待核对/).waitFor()
      for(const i of [0,1]){
        await cards.nth(i).getByRole('button',{name:'批准这条补充'}).click()
        await cards.nth(i).getByText(/已批准/).waitFor()
      }
      await release('invoice')
      await cards.first().getByText('日期筛选',{exact:true}).waitFor()
      assert.equal(await cards.last().locator('pre').count(),0)
      await release('invoice-2')
      await until(async()=>(await events()).filter(e=>e.what==='prompt-'+text).length===2,'distinct insertions')
      await input.fill('发票导出再加复核人')
      assert.equal(await picker.inputValue(),id)
      await release('invoice-3')
      await cards.last().getByText('已按月份汇总导出金额。',{exact:true}).waitFor()
      await l('current').getByText('执行已完成。',{exact:true}).waitFor()
      await l('route-note').getByText(/目标已变化/).waitFor()
      await input.press('Enter')
      assert.equal(starts,1);assert.equal(requests.length,2);assert.equal(approved.length,3)
      assert.equal(await input.inputValue(),'发票导出再加复核人')
      await picker.selectOption(id)
      await b('预览引用').waitFor()
      assert.deepEqual(await l('thread .agent pre').allTextContents(),
        ['已生成发票导出样表。','日期筛选已加入导出条件。','已按月份汇总导出金额。'])
      await input.fill('');await l('new').click()
      await start('梳理登录改版清单')
      hold=Promise.withResolvers()
      await type('登录改版再加手机验证码')
      await until(()=>requests.length===3,'first receipt held')
      await type('登录改版再加找回密码')
      await cards.nth(1).waitFor()
      await l('new').click()
      hold.resolve()
      await until(()=>requests.length===4,'second staged for original task')
      assert.equal(approved.length,4);assert.equal(starts,2)
      assert.equal(await l('thread article').count(),0)
      assert.deepEqual(requests.slice(-2).map(x=>x.text),['登录改版再加手机验证码','登录改版再加找回密码'])
      await release('login')
      assert.deepEqual(faults,[])
      console.log(JSON.stringify({sameTextReceipts:2,liveForeground:true,staleRefused:true,orderedAfterNavigation:true}))
    }finally{hold?.resolve();await context.close()}
  },{sendReview:true})
}
try{await exercise(1180,false);await exercise(386,true);await foreground()}finally{await browser.close()}
