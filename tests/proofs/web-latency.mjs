// Browser-visible latency, including approval, real SQLite, the loopback
// worker and process creation. No network or credentials outside the fixture.
import assert from 'node:assert/strict'
import {writeFile,unlink} from 'node:fs/promises'
import {setTimeout as delay} from 'node:timers/promises'
import {join} from 'node:path'
import {createRequire} from 'node:module'
import {withLocalPeers} from '../helpers/runtime-proof/runtime-pair.mjs'
import {stats,round,until} from '../helpers/runtime-proof/base.mjs'
const {RUNDO_BROWSER_TOOL:tool,RUNDO_BROWSER_EXECUTABLE:executablePath}=process.env
const repetitions=Number(process.argv[2]??36)
const flags=process.argv.slice(3)
assert.ok(flags.every(s=>s==='--trace'||s==='--slow'||s==='--compare-activity'))
const compare=flags.includes('--compare-activity')
if(compare)assert.ok(repetitions>=4&&repetitions%4===0,'Use a multiple of four for ABBA blocks')
const slow=flags.includes('--slow'),tracing=slow||flags.includes('--trace')
// Delays are relative to the peer's session/new, in addition to spawn and
// transport cost. Sweep either side of typical UI polling windows.
const stalls=[0,50,130,350,650,1100]
if(!tool||!executablePath)throw Error('Provide the local Chrome and Playwright Core paths.')
assert.ok(Number.isSafeInteger(repetitions)&&repetitions>0&&repetitions<=300)
const {chromium}=createRequire(join(tool,'proof.cjs'))('playwright-core')
const browser=await chromium.launch({headless:true,chromiumSandbox:true,executablePath,
  args:['--no-proxy-server','--disable-background-networking','--no-first-run','--disable-sync','--disable-extensions']})
try{
  const report=await withLocalPeers(async({dir,origin,token,events,faults})=>{
    const context=await browser.newContext({viewport:{width:1366,height:820},serviceWorkers:'block',locale:'zh-CN'})
    const page=await context.newPage(),l=s=>page.locator(s),button=name=>page.getByRole('button',{name,exact:true})
    let writes=0,reads=0,streams=0
    page.on('pageerror',e=>faults.push(e.message))
    page.setDefaultTimeout(5500)
    await context.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url())
      if(url.origin!==origin){faults.push('foreign');return route.abort()}
      if(req.method()==='POST')writes++
      if(url.pathname.endsWith('/output-stream'))streams++
      if(req.method()==='GET'&&url.pathname.startsWith('/v1/'))reads++
      return route.continue()
    })
    const turns=[]
    try{
      await page.goto(origin+'/chat')
      await l('#chat-token').fill(token)
      await l('#chat-connect button').click()
      // The page records the first frame with visible text, not the arrival
      // of the HTTP response or Playwright's next opportunity to poll.
      await page.evaluate(({tracing,compare})=>{
        document.addEventListener('click',event=>{
          if(compare&&event.target.closest('#chat-send')){
            const start=performance.now()
            window.received=null
            const frame=()=>{
              if(document.querySelector('#chat-current details.approval')?.checkVisibility())window.received=performance.now()-start
              else if(performance.now()-start<5000)requestAnimationFrame(frame)
            }
            requestAnimationFrame(frame)
          }
          if(event.target.closest('button')?.textContent!=='批准执行')return
          const start=performance.now(),times=tracing?{start}:{}
          window.lastTurn=times
          const sample=()=>{
            if(times!==window.lastTurn)return
            const t=performance.now()-start
            const reply=document.querySelector('#chat-thread .agent>pre')
            if(reply?.textContent==='synthetic'&&reply.checkVisibility()&&reply.getBoundingClientRect().height>0){
              times.first??=t
              if([...document.querySelectorAll('#chat-thread button')].some(el=>el.getAttribute('aria-label')==='认可回复'&&el.checkVisibility())){
                times.done=t
                return
              }
            }
            if(t<5000)requestAnimationFrame(sample)
          }
          requestAnimationFrame(sample)
        },true)
      },{tracing,compare})
      for(let i=0;i<repetitions;i++){
        if(i)await l('#chat-new').click()
        // Interleave closed and side-by-side views in the same browser and
        // SQLite instance. Browsing is read-only. Never use the activity
        // buttons to send or approve the foreground request.
        const open=compare&&[1,2].includes(i%4)
        if(open){
          await l('#chat-activity').click()
          await l('#chat-activity-rows button.item').first().waitFor()
        }
        await l('#chat-message').fill('B')
        await l('#chat-send').click()
        await button('批准执行').waitFor()
        if(compare)await page.waitForFunction(()=>window.received>0)
        const stall=slow?stalls[i%stalls.length]:0
        if(stall)await writeFile(join(dir,'hold'),'')
        await page.evaluate(trace=>{
          window.lastTurn=null
          if(trace)performance.clearResourceTimings()
        },tracing)
        const before=reads
        await button('批准执行').click()
        if(stall){
          await until(async()=>(await events()).at(-1)?.what==='barrier','session/new')
          await delay(stall)
          await writeFile(join(dir,'release'),'')
        }
        await page.waitForFunction(()=>window.lastTurn?.done>0)
        const {first,done}=await page.evaluate(()=>window.lastTurn)
        assert.ok(done>=first&&first>0)
        const turn={first:round(first),done:round(done),reads:reads-before}
        if(compare){
          const received=await page.evaluate(()=>window.received)
          assert.ok(received>0)
          assert.equal(await l('#chat-activities').isVisible(),open)
          // The committed foreground result should reach an idle Activity
          // view even if the periodic inbox refresh is several seconds away.
          if(open)await l('#chat-activity-rows .item[aria-current=true][data-state=history]').waitFor({timeout:2000})
          Object.assign(turn,{open,received:round(received)})
        }
        if(tracing){
          // Retain only phases and durations. Never write URLs, response bodies,
          // session IDs, task IDs or browser tokens into trace data.
          const {at,requests}=await page.evaluate(()=>{
            const {start}=window.lastTurn
            const requests=performance.getEntriesByType('resource')
              .filter(r=>r.initiatorType==='fetch'&&r.startTime>=start)
              .map(r=>{
                const part=new URL(r.name).pathname.split('/').pop()
                const kind=['approval','output','output-stream','tasks'].includes(part)?part:'detail'
                return {kind,start:Math.round(r.startTime-start),end:Math.round(r.responseEnd-start)}
              })
            return {at:performance.timeOrigin+start,requests}
          })
          const prompt=(await events()).filter(e=>e.what==='prompt-B')[i]
          assert.ok(prompt)
          Object.assign(turn,{stall,peer:round(prompt.at-at),requests})
        }
        turns.push(turn)
        if(stall){
          await unlink(join(dir,'hold'))
          await unlink(join(dir,'release'))
        }
      }
    }finally{await context.close()}
    assert.equal(writes,2*repetitions)
    assert.equal((await events()).filter(e=>e.what==='prompt-B').length,repetitions)
    assert.deepEqual(faults,[])
    const group=open=>{
      const views=turns.filter(t=>t.open===open)
      return {sendToReview:stats(views.map(t=>t.received)),approveToReply:stats(views.map(t=>t.first)),approveToDone:stats(views.map(t=>t.done))}
    }
    return {scope:'ms from click to first animation frame with visible reply and review control, synthetic immediate answer',
      ...(compare?{closed:group(false),open:group(true)}:{}),
      browser:browser.version(),writes,streams,first:stats(turns.map(t=>t.first)),done:stats(turns.map(t=>t.done)),
      reads:stats(turns.map(t=>t.reads)),turns}
  })
  console.log(JSON.stringify(report,null,2))
}finally{await browser.close()}
