// Eight actual sends to the local Web IM. Hold all synthetic workers, then
// make the earlier ones finish in a different order while the latest is busy.
import assert from 'node:assert/strict'
import {readFile,writeFile} from 'node:fs/promises'
import {createRequire} from 'node:module'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {withLocalPeers} from '../helpers/runtime-proof/runtime-pair.mjs'
import {stats,until} from '../helpers/runtime-proof/base.mjs'

const {RUNDO_BROWSER_TOOL:tool,RUNDO_BROWSER_EXECUTABLE:executablePath}=process.env
if(!tool||!executablePath)throw Error('Supply Chromium and Playwright Core paths')
const {chromium}=createRequire(join(tool,'proof.cjs'))('playwright-core')
const browser=await chromium.launch({headless:true,executablePath,chromiumSandbox:true,
  args:['--no-proxy-server','--disable-background-networking','--no-first-run','--disable-sync','--disable-extensions']})
const strict=process.argv.includes('--strict')
async function exercise(drop,ninth=false){
  await withLocalPeers(async({dir,origin,token,events,faults})=>{
    const context=await browser.newContext({viewport:{width:1152,height:820},serviceWorkers:'block',locale:'zh-CN'})
    const page=await context.newPage()
    const l=s=>page.locator('#chat-'+s)
    page.setDefaultTimeout(8500)
    const created=new Set(),approved=new Set()
    let reads=0,batches=0,writes=0,dropped=0
    page.on('pageerror',err=>faults.push(err.message))
    await context.route('**/*',async route=>{
      const req=route.request(),u=new URL(req.url())
      if(u.origin!==origin){faults.push('foreign');return route.abort()}
      if(req.method()==='POST'){
        writes++
        if(u.pathname.endsWith('/tasks'))created.add(req.postDataJSON().messageId)
        if(u.pathname.endsWith('/approval'))approved.add(req.postDataJSON().approvalId)
      }else if(u.pathname.startsWith('/v1/')){
        reads++
        if(u.pathname.endsWith('/chat-tail')){
          batches++
          if(drop&&!dropped){dropped++;return route.abort()}
        }
      }
      return route.continue()
    })
    try{
      await page.goto(origin+'/chat')
      await l('token').fill(token)
      await l('connect button').click()
      await l('mode').click()
      await l('approve-on-send').click()
      const input=l('message')
      for(let n=0;n<8;n++){
        await input.fill('Burst-'+n)
        await input.press('Enter')
        await l('current .you p').filter({hasText:'Burst-'+n}).waitFor()
      }
      await until(async()=>(await events()).filter(e=>e.what.startsWith('prompt-Burst')).length===8,'all eight submitted')
      await page.waitForFunction(()=>[...document.querySelectorAll('#chat-thread .agent')].filter(p=>p.textContent.includes('正在后台处理')).length===8)
      assert.equal(created.size,8)
      assert.equal(approved.size,8)
      assert.equal(writes,16)
      if(ninth){
        await input.fill('Burst-8')
        await input.press('Enter')
        await l('current .agent').getByText(/排队等待启动/).waitFor()
        assert.equal(await l('thread article').count(),9)
        assert.equal((await events()).filter(e=>e.what.startsWith('prompt-')).length,8)
        await writeFile(join(dir,'release-0'),'')
        await l('thread article').first().getByText('回复 0',{exact:true}).waitFor()
        await until(async()=>(await events()).some(e=>e.what==='prompt-Burst-8'),'ninth submitted')
        await l('current .agent').getByText(/正在后台处理/).waitFor()
        await input.fill('本地草稿')
        await l('new').click()
        await l('thread').waitFor({state:'hidden'})
        const count=batches
        await Promise.all(Array.from({length:8},(_,i)=>writeFile(join(dir,'release-'+(i+1)),'')))
        await until(async()=>(await events()).filter(e=>e.what.startsWith('answer-')).length===9,'all nine replied')
        await delay(1750)
        assert.equal(batches,count)
        assert.equal(await l('thread article').count(),0)
        assert.equal(await input.inputValue(),'本地草稿')
        assert.equal(created.size,9)
        assert.equal(approved.size,9)
        assert.equal(writes,18)
        const wire=await events()
        for(let i=0;i<9;i++)assert.equal(wire.filter(e=>e.what==='prompt-Burst-'+i).length,1)
        assert.deepEqual(faults,[])
        console.log(JSON.stringify({queuedNinth:true,retainedOldest:true,stoppedOnTopicChange:true,writes}))
        return
      }
      await input.fill('草稿要保留')
      await page.evaluate(()=>{
        window.painted=[]
        function sample(){
          const cards=[...document.querySelectorAll('#chat-thread article')]
          cards.forEach((c,i)=>{
            const el=c.querySelector('.agent>pre')
            if(el?.textContent==='回复 '+i&&el.checkVisibility()&&el.getBoundingClientRect().height>0)
              window.painted[i]??=performance.timeOrigin+performance.now()
          })
          if(window.painted.filter(Boolean).length<8)requestAnimationFrame(sample)
        }
        requestAnimationFrame(sample)
      })
      const before=reads
      // The newest turn must not be required to finish before earlier replies appear.
      for(const n of [3,1,6,0,2,5,4]){
        await delay(115)
        await writeFile(join(dir,'release-'+n),'')
      }
      await page.waitForFunction(()=>window.painted.filter(Boolean).length===7)
      assert.equal(await l('current .agent>pre').textContent(),'')
      await writeFile(join(dir,'release-7'),'')
      await page.waitForFunction(()=>window.painted.filter(Boolean).length===8)
      await page.getByRole('button',{name:'认可回复',exact:true}).waitFor()
      assert.equal(await input.inputValue(),'草稿要保留')
      const jump=l('results')
      await jump.waitFor()
      const previous=await page.evaluate(()=>document.getElementById('chat-stage').scrollTop)
      assert.ok(previous>0)
      await jump.click()
      assert.ok(await page.evaluate(()=>document.getElementById('chat-stage').scrollTop)<previous)
      assert.equal(await input.inputValue(),'草稿要保留')
      assert.equal(await l('thread article').count(),8)
      const times=await page.evaluate(()=>window.painted)
      const wire=await events(),latencies=[]
      for(let i=0;i<8;i++){
        assert.equal(wire.filter(e=>e.what==='prompt-Burst-'+i).length,1)
        assert.equal(await l('thread .agent>pre').nth(i).textContent(),'回复 '+i)
        latencies.push(times[i]-wire.find(e=>e.what==='answer-'+i).at)
      }
      assert.equal(writes,16)
      assert.deepEqual(faults,[])
      console.log(JSON.stringify({drop,created:created.size,approved:approved.size,writes,reads:reads-before,batches,dropped,
        earlierMs:stats(latencies.slice(0,7)),foregroundMs:stats(latencies.slice(-1)),paintMs:latencies.map(v=>Math.round(v*100)/100)}))
      if(strict)assert.ok(batches>0&&dropped===Number(drop))
      if(strict&&drop)assert.ok(batches>1,'a lost batch should reconnect from the earlier cursors')
    }finally{await context.close()}
  },{sendReview:true})
}
// Drive the locked Codex translator through the actual Web IM and manual
// approvals as well. Its only native peer is a synthetic app-server.
async function codexBridge(){
  const {codexBurstLab}=await import('../helpers/runtime-proof/codex-burst.ts')
  const {listenRuntimeLoopback}=await import('../../apps/server/src/runtime/loopback.ts')
  const {lab,config,log}=await codexBurstLab(true)
  const s=await lab.start(config),faults=[]
  const listener=await listenRuntimeLoopback(s.runtime,0,e=>faults.push(e))
  const context=await browser.newContext({viewport:{width:375,height:768},serviceWorkers:'block',locale:'zh-CN'})
  const page=await context.newPage(),cards=page.locator('#chat-thread article')
  let posts=0,tails=0
  page.on('pageerror',e=>faults.push(e.name))
  page.setDefaultTimeout(9000)
  await context.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url())
    if(url.origin!==listener.url){faults.push('foreign');return route.abort()}
    if(req.method()==='POST')posts++
    if(url.pathname.endsWith('/chat-tail'))tails++
    return route.continue()
  })
  const release=i=>writeFile(join(lab.dir,'release-'+i),'')
  try{
    await page.goto(listener.url+'/chat')
    await page.locator('#chat-token').fill(s.host.ownerToken)
    await page.locator('#chat-connect button').click()
    const input=page.locator('#chat-message')
    for(let i=0;i<3;i++){
      await input.fill('Synthetic burst '+i)
      await input.press('Enter')
      await page.getByRole('button',{name:'批准执行',exact:true}).click()
      await page.getByRole('button',{name:'批准执行',exact:true}).waitFor({state:'detached'})
    }
    await input.fill('保留草稿')
    await cards.nth(0).getByText(/Codex 正在重试连接/).waitFor()
    for(const n of [1,2])await cards.nth(n).getByText(/Codex 已接收消息/).waitFor()
    await until(()=>tails>0,'multiplexed reader started')
    await page.getByRole('button',{name:'作为补充',exact:true}).click()
    await page.locator('#chat-progress-status').getByText(/原草稿已保留/).waitFor()
    assert.equal(await page.locator('#chat-input-text').inputValue(),'保留草稿')
    assert.equal(await page.locator('#chat-input-mode').inputValue(),'queue')
    assert.equal(posts,6)
    await page.keyboard.press('Escape')
    for(const n of [1,0,2]){
      await release(n)
      await cards.nth(n).getByText('Answer '+n,{exact:true}).waitFor()
      if(n!==2)assert.equal(await cards.last().locator('.agent>pre').textContent(),'')
    }
    await page.getByRole('button',{name:'认可回复',exact:true}).waitFor()
    assert.equal(await input.inputValue(),'保留草稿')
    assert.deepEqual(await cards.locator('.agent>pre').allTextContents(),['Answer 0','Answer 1','Answer 2'])
    assert.doesNotMatch(await page.locator('body').textContent(),/private (warning|retry|reasoning)/)
    assert.equal((await readFile(log,'utf8')).split('\n').filter(m=>m==='turn/start').length,3)
    assert.equal(posts,6)
    assert.deepEqual(faults,[])
    console.log(JSON.stringify({manualApprovals:3,lockedBridge:true,syntheticNative:true,orderedReplies:3,observedRetry:true,posts,tails}))
  }finally{
    await Promise.all([0,1,2].map(release))
    await context.close()
    await listener.close()
    await s.close()
    await lab.close()
  }
}
try{
  await exercise(false)
  if(strict)await exercise(true)
  if(strict)await exercise(false,true)
  if(strict)await codexBridge()
}finally{await browser.close()}
