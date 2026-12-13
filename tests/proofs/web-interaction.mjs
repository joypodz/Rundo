// Interaction samples with a large local inbox, without sending a single turn.
// requestAnimationFrame indicates a rendering opportunity, not physical paint.
import {join} from 'node:path'
import {createRequire} from 'node:module'
import assert from 'node:assert/strict'
import {withLocalPeers} from '../helpers/runtime-proof/runtime-pair.mjs'
import {stats,round} from '../helpers/runtime-proof/base.mjs'

const {RUNDO_BROWSER_TOOL:tool,RUNDO_BROWSER_EXECUTABLE:executablePath}=process.env
if(!tool||!executablePath)throw Error('Provide the local Chrome and Playwright Core paths.')
const {chromium}=createRequire(join(tool,'proof.cjs'))('playwright-core')
const browser=await chromium.launch({headless:true,chromiumSandbox:true,executablePath,
  args:['--no-proxy-server','--disable-background-networking','--no-first-run','--disable-sync','--disable-extensions']})
const history=50_000
try{
  const views=await withLocalPeers(async({origin,token,events,faults})=>{
    const results=[]
    for(const [width,height,colorScheme] of [[1440,930,'light'],[375,820,'dark']]){
      const ctx=await browser.newContext({viewport:{width,height},serviceWorkers:'block',locale:'zh-CN',colorScheme})
      try{
        const page=await ctx.newPage(),l=s=>page.locator(s)
        const input=l('#chat-message')
        let writes=0,lists=0,privateReads=0
        page.on('pageerror',e=>faults.push(e.message))
        page.setDefaultTimeout(5500)
        await ctx.route('**/*',async route=>{
          const req=route.request(),url=new URL(req.url())
          if(url.origin!==origin){faults.push('foreign');return route.abort()}
          if(req.method()!=='GET')writes++
          if(url.pathname.endsWith('/activity'))lists++
          if(url.searchParams.has('titles')||url.pathname.includes('/output'))privateReads++
          return route.continue()
        })
        await page.goto(origin+'/chat')
        await l('#chat-token').fill(token)
        await l('#chat-connect button').click()
        await input.waitFor()
        await l('#chat-recent button').first().waitFor({state:'attached'})
        await page.evaluate(()=>{
          const series={typing:[],open:[],next:[]}
          window.samples=series
          const by=id=>document.getElementById('chat-'+id)
          const record=(key,check)=>{
            const start=performance.now()
            const frame=()=>{
              const elapsed=performance.now()-start
              if(check())series[key].push(elapsed)
              else if(elapsed<4500)requestAnimationFrame(frame)
            }
            requestAnimationFrame(frame)
          }
          document.addEventListener('input',event=>{
            if(event.target!==by('message')||!event.isTrusted)return
            const length=event.target.value.length
            record('typing',()=>by('message').value.length>=length&&by('message').checkVisibility())
          },true)
          document.addEventListener('click',event=>{
            const btn=event.target.closest('button')
            const page=btn===by('activity')?1:btn===by('more')?2:0
            if(page)record(page===1?'open':'next',()=>{
              const rows=by('activity-rows').querySelectorAll('button.item')
              return by('activities').open&&rows.length===40*page&&rows[0].checkVisibility()&&
                rows[0].getBoundingClientRect().height>0
            })
          },true)
        })
        await input.focus()
        const text='请先核实本周进度，保留原始资料。'
        const count=120,opens=30
        for(let i=0;i<count;i++)await page.keyboard.insertText(text)
        await page.waitForFunction(n=>window.samples.typing.length===n,count)
        for(let i=1;i<=opens;i++){
          await l('#chat-activity').click()
          await page.waitForFunction(n=>window.samples.open.length===n,i)
          await l('#chat-more').click()
          await page.waitForFunction(n=>window.samples.next.length===n,i)
          await page.keyboard.press('Escape')
          await l('#chat-activities').waitFor({state:'hidden'})
          assert.equal(await page.evaluate(()=>document.activeElement?.id),'chat-activity')
        }
        const data=await page.evaluate(()=>window.samples)
        assert.equal(await input.inputValue(),text.repeat(count))
        assert.ok(lists>=opens*2)
        assert.equal(writes,0);assert.equal(privateReads,0)
        assert.equal((await events()).length,0);assert.deepEqual(faults,[])
        const samples=Object.fromEntries(Object.entries(data).map(([key,x])=>[key,{...stats(x),raw:x.map(round)}]))
        results.push({width,height,colorScheme,lists,writes,privateReads,charactersPerEvent:text.length,...samples})
      }finally{await ctx.close()}
    }
    return results
  },{history})
  console.log(JSON.stringify({history,browser:browser.version(),views,
    scope:'ms from trusted input or click to first animation frame with updated field or 40 / 80 loaded activity buttons'}))
}finally{await browser.close()}
