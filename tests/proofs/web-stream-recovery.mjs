// Browser against a real, isolated, on-disk runtime. Drop transport responses,
// never mutate the database to make a historical read pass.
import assert from 'node:assert/strict'
import {writeFile,mkdir} from 'node:fs/promises'
import {join} from 'node:path'
import {createRequire} from 'node:module'
import {withLocalPeers} from '../helpers/runtime-proof/runtime-pair.mjs'

const {RUNDO_BROWSER_TOOL:tool,RUNDO_BROWSER_EXECUTABLE:executablePath,RUNDO_BROWSER_PROOFS:shots}=process.env
if(!tool||!executablePath)throw Error('Provide the local Chrome and Playwright Core paths.')
const {chromium}=createRequire(join(tool,'proof.cjs'))('playwright-core')
const browser=await chromium.launch({headless:true,chromiumSandbox:true,executablePath,
  args:['--no-proxy-server','--disable-background-networking','--no-first-run','--disable-sync','--disable-extensions']})
const task='阅读演练'
async function exercise(mode,width,height){
  await withLocalPeers(async({dir,origin,token,faults,events})=>{
    const context=await browser.newContext({viewport:{width,height},serviceWorkers:'block',locale:'zh-CN',
      colorScheme:width<500?'dark':'light'})
    const page=await context.newPage(),l=s=>page.locator(s),button=name=>page.getByRole('button',{name,exact:true})
    let dropped=false,history=false,streams=0,reads=0,writes=0
    page.on('pageerror',error=>faults.push(error.message))
    page.setDefaultTimeout(8000)
    await context.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url())
      if(url.origin!==origin){faults.push('foreign');return route.abort()}
      if(req.method()==='POST')writes++
      if(url.pathname.endsWith('/output-stream')){
        streams++
        if(mode==='eof'||streams===1&&mode==='gap'){
          const body=mode==='eof'?'':'id: 2\nevent: output\ndata: [{"seq":2,"text":"bad-frame"}]\n\n'
          return route.fulfill({status:200,contentType:'text/event-stream',body})
        }
      }
      if(url.pathname.endsWith('/output')){
        reads++
        if(history&&!dropped){dropped=true;return route.abort('failed')}
      }
      return route.continue()
    })
    try{
      await page.goto(origin+'/chat')
      await l('#chat-token').fill(token)
      await l('#chat-connect button').click()
      await l('#chat-message').fill(task)
      await l('#chat-send').click()
      await button('批准执行').click()
      const reply=l('#chat-thread .agent>pre'),stage=l('#chat-stage')
      const contains=text=>reply.filter({hasText:text}).waitFor()
      await contains('第 80 节')
      const accessible=()=>button('请求取消').evaluate(button=>{
        const r=button.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2
        return r.bottom<=innerHeight&&r.top>0&&button.contains(document.elementFromPoint(x,y))
      })
      assert.equal(await l('#chat-stop').isVisible(),true)
      assert.equal(await l('#chat-send').isVisible(),false)
      assert.ok(await accessible(),'long output must not displace the stop control')
      assert.ok(streams>=1)
      if(mode!=='pass')assert.ok(reads>0,'a dropped or broken stream must recover via the checked cursor')
      assert.equal(await reply.evaluate(el=>el.textContent.includes('bad-frame')),false)
      const distance=()=>stage.evaluate(s=>s.scrollHeight-s.clientHeight-s.scrollTop)
      assert.ok((await distance())<=2,'should follow new text initially')
      await l('#chat-message').fill('保留尚未发送的草稿')
      assert.equal(await l('#chat-stop').isVisible(),false)
      assert.equal(await l('#chat-send').isVisible(),true)
      const top=await stage.evaluate(s=>{s.scrollTop=300;return s.scrollTop})
      assert.ok(top>0)
      assert.ok(await accessible(),'reading older text must leave the stop control reachable')
      // A compact completion header changes the scroll offset. Track what
      // stays under the reader's eyes rather than the container's scrollTop.
      // A receipt can replace the reply between resolving a locator and
      // evaluating it. Read the live node and make the selection atomically.
      const reading=select=>page.evaluate(select=>{
        const el=document.querySelector('#chat-thread .agent>pre')
        const node=el.firstChild,selection=getSelection()
        if(select){
          const offset=node.data.indexOf('里程碑',180)
          selection.setBaseAndExtent(node,offset,node,offset+3)
        }
        const box=el.getBoundingClientRect()
        if(!box.height||box.top>=0||box.bottom<=0)throw Error('reply is not at reading position')
        return {top:box.top,selected:selection.toString()}
      },select)
      const {top:anchor,selected}=await reading(mode!=='pass')
      if(mode!=='pass')assert.equal(selected,'里程碑')
      await writeFile(join(dir,'next'),'')
      await contains('更新到了第二段。')
      const next=await reading(false)
      assert.ok(Math.abs(next.top-anchor)<=2,'reading position moved '+anchor+' → '+next.top)
      assert.equal(next.selected,selected)
      await writeFile(join(dir,'finish'),'')
      await contains('全部段落已提交。')
      await button('认可回复').waitFor({state:'attached'})
      const {top:finalPosition,selected:finalSelection}=await reading(false)
      assert.ok(Math.abs(finalPosition-anchor)<=2,'reading position moved on completion '+anchor+' → '+finalPosition)
      assert.equal(finalSelection,selected,'selection lost after completion')
      if(shots)await page.screenshot({path:join(shots,'reading-'+width+'.png')})
      await button('回到最新回复').click()
      assert.ok((await distance())<=2)
      assert.equal(await l('#chat-message').inputValue(),'保留尚未发送的草稿')
      const full=await reply.textContent()
      assert.equal((full.match(/里程碑/g)||[]).length,80)
      assert.equal((full.match(/第二段/g)||[]).length,1)
      history=true
      await l('#chat-activity').click()
      await l('#chat-activity-rows button.item').first().click()
      // Refocusing the visible task must preserve both local text and the
      // reader's draft. Only leaving and reopening counts as history.
      assert.equal(await reply.textContent(),full)
      assert.equal(await l('#chat-message').inputValue(),'保留尚未发送的草稿')
      assert.equal(dropped,false)
      await l('#chat-inspector [data-close]').click()
      await l('#chat-new').click()
      assert.equal(await reply.count(),0)
      await l('#chat-activity').click()
      await l('#chat-activity-rows button.item').first().click()
      const reveal=button('查看 Agent 回复')
      await reveal.waitFor()
      assert.equal(dropped,false)
      await reveal.click()
      const recovered=l('#chat-inspector-result pre')
      await recovered.filter({hasText:'全部段落已提交。'}).waitFor()
      assert.equal(dropped,true)
      assert.equal(await recovered.textContent(),full)
      assert.equal(await reply.count(),0)
      assert.doesNotMatch(await l('#chat-status').textContent(),/暂时无法/)
      assert.equal(writes,2,'only submit and approve')
      assert.equal((await events()).filter(e=>e.what==='prompt-'+task).length,1)
      assert.deepEqual(faults,[])
      console.log(JSON.stringify({mode,width,streams,reads,writes,historyDropRecovered:dropped,selection:!!selected}))
    }finally{await context.close()}
  })
}
async function unsealed(){
  await withLocalPeers(async({dir,origin,token,faults,events})=>{
    const context=await browser.newContext({viewport:{width:1060,height:720},serviceWorkers:'block',locale:'zh-CN'})
    const page=await context.newPage(),l=s=>page.locator(s),button=name=>page.getByRole('button',{name,exact:true})
    page.on('pageerror',e=>faults.push(e.message))
    page.setDefaultTimeout(8500)
    let address,writes=0
    await context.route('**/*',async route=>{
      const r=route.request(),url=new URL(r.url())
      if(url.origin!==origin){faults.push('foreign');return route.abort()}
      if(r.method()==='POST')writes++
      if(url.pathname.endsWith('/output-stream')&&url.searchParams.get('preview')==='1')address=url.pathname.slice(0,-7)
      await route.continue()
    })
    try{
      await page.goto(origin+'/chat')
      await l('#chat-token').fill(token)
      await l('#chat-connect button').click()
      await l('#chat-message').fill('进度演练')
      await l('#chat-send').click()
      await button('批准执行').click()
      const current=l('#chat-thread .agent>pre[aria-busy=true]')
      const reply=l('#chat-thread .agent>pre')
      await current.filter({hasText:'还在整理'}).waitFor()
      assert.ok(address?.endsWith('/output'))
      const stable=async()=>fetch(origin+address+'?after=104&review=1',{
        headers:{authorization:'Bearer rundo-owner-'+token},signal:AbortSignal.timeout(3000)
      }).then(r=>r.json())
      assert.deepEqual(await stable(),{chunks:[],nextAfter:104})
      assert.equal(await button('认可回复').count(),0)
      assert.equal(await button('复制回复').count(),0)
      const select=await page.evaluate(()=>{
        const el=document.querySelector('#chat-thread .agent>pre[aria-busy=true]')
        const selection=getSelection(),node=el.firstChild,at=node.data.lastIndexOf('还在')
        selection.setBaseAndExtent(node,at,node,at+4)
        return selection.toString()
      })
      assert.equal(select,'还在整理')
      await writeFile(join(dir,'more'),'')
      await current.filter({hasText:'剩余细节。'}).waitFor()
      assert.equal(await page.evaluate(()=>getSelection().toString()),select)
      assert.deepEqual(await stable(),{chunks:[],nextAfter:104})
      if(shots)await page.screenshot({path:join(shots,'unsealed-1060.png')})
      await writeFile(join(dir,'finish'),'')
      await button('认可回复').waitFor({state:'attached'})
      assert.equal(await current.count(),0)
      const body=await reply.textContent()
      assert.ok(body.endsWith('还在整理剩余细节。现在可以核对了。'))
      assert.equal(body.match(/还在整理/g)?.length,1)
      assert.equal(body.match(/已核对/g)?.length,104)
      assert.equal(await page.evaluate(()=>getSelection().toString()),select)
      const end=await stable()
      assert.equal(end.nextAfter,105)
      assert.equal(end.chunks.length,1)
      assert.equal(end.chunks[0].text,'还在整理剩余细节。现在可以核对了。')
      assert.equal(writes,2)
      assert.equal((await events()).filter(e=>e.what==='prompt-进度演练').length,1)
      assert.deepEqual(faults,[])
      console.log(JSON.stringify({mode:'preview',width:1060,writes,stable:104,afterSeal:105,selection:true,finalCopies:1}))
    }finally{await writeFile(join(dir,'finish'),'');await context.close()}
  })
}
try{
  if(shots)await mkdir(shots,{recursive:true})
  await unsealed()
  for(const size of [['eof',375,722],['gap',1060,770],['pass',320,650]])await exercise(...size)
}finally{await browser.close()}
