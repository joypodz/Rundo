// Run against a fresh socket-only server and a clean browser. Hold one write
// inside a real transaction, then roll it back. Exercise three other live stops.
import {randomUUID} from 'node:crypto'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {fileURLToPath} from 'node:url'
import {readFile,realpath,mkdir} from 'node:fs/promises'
import {join} from 'node:path'
import {owner,driver,source,temp,until} from '../helpers/runtime-proof/base.mjs'
import {privatePostgres,transactionPort} from '../helpers/runtime-proof/private-postgres.mjs'
const {postgresRuntimeMigration,PostgresRuntimeRepository}=await source('packages/db/src/runtime/postgres.ts')
const {createPostgresRuntimeApp}=await source('apps/server/src/runtime/postgres-app.ts')
const {listenRuntimeLoopback}=await source('apps/server/src/runtime/loopback.ts')
const {enrollLocalRuntime}=await source('apps/server/src/runtime/local-enrollment.ts')
const {initLocalToken}=await source('packages/protocol/src/local/token.ts')
const {RUNDO_BROWSER_TOOL:tool,RUNDO_BROWSER_EXECUTABLE:executablePath,RUNDO_BROWSER_PROOFS:shots}=process.env
if(!tool||!executablePath)throw Error('Set the dedicated local browser and Playwright Core paths.')
const {chromium}=createRequire(join(tool,'proof.cjs'))('playwright-core')
const browser=await chromium.launch({headless:true,chromiumSandbox:true,executablePath,
  args:['--no-proxy-server','--disable-background-networking','--no-first-run','--disable-sync','--disable-extensions']})
async function exercise(dir,{root,info,pool}){
  await root.query(postgresRuntimeMigration)
  const directory=join(dir,'private')
  await initLocalToken(directory)
  const host=await enrollLocalRuntime({directory,owner:owner.actor,tenant:owner.tenant,port:0,
    agent:{workspace:'local',root:dir,label:'Local proof',executable:await realpath(process.execPath),
      args:[fileURLToPath(new URL('../helpers/runtime-proof/hold-peer.mjs',import.meta.url)),dir]}})
  const pg=pool(),faults=[]
  const store={query:(...args)=>pg.query(...args),async transaction(fn){
    const client=await pg.connect()
    try{return await transactionPort(client).transaction(fn)}finally{client.release()}
  }}
  const app=createPostgresRuntimeApp({store,owner,ownerToken:host.ownerToken,driverId:driver,
    acpOptionSource:host.acpOptionSource,localExecutionAvailable:host.localExecutionAvailable,
    hooks:{selectedEnrollment:host.selectedEnrollment,bind:host.bind,reconcileResult:host.reconcileResult,onText(){}}})
  const listener=await listenRuntimeLoopback(app,0,()=>faults.push('runtime'))
  const origin=listener.url,tasks=origin+'/v1/runtime/tasks'
  const context=await browser.newContext({viewport:{width:375,height:768},locale:'zh-CN',serviceWorkers:'block',colorScheme:'dark'})
  const page=await context.newPage(),l=s=>page.locator(s),button=name=>page.getByRole('button',{name,exact:true})
  page.setDefaultTimeout(9000)
  page.on('pageerror',()=>faults.push('page'))
  let browserPosts=0
  await context.route('**/*',route=>{
    const req=route.request()
    if(new URL(req.url()).origin!==origin){faults.push('foreign');return route.abort()}
    if(req.url()===tasks&&req.method()==='POST')browserPosts++
    return route.continue()
  })
  const headers={authorization:'Bearer rundo-owner-'+host.ownerToken,origin,'content-type':'application/json','sec-fetch-site':'same-origin'}
  const call=(path,body)=>fetch(tasks+path,{headers,method:body?'POST':'GET',body:body?JSON.stringify(body):undefined,
    redirect:'error',signal:AbortSignal.timeout(5000)})
  const enqueue=async text=>{
    const response=await call('',{messageId:randomUUID(),text})
    assert.equal(response.status,201)
    const {task}=await response.json()
    assert.match(task.id,/^[a-f0-9-]{36}$/)
    return task
  }
  const approve=async({id,approval})=>assert.equal((await call('/'+id+'/approval',{
    approvalId:approval.id,actionDigest:approval.actionDigest,decision:'approve'})).status,200)
  const state=async id=>(await (await call('/'+id+'/status')).json()).task.state
  const stopped=id=>until(async()=>await state(id)==='cancelled','terminal stop')
  const release=()=>root.query('SELECT pg_advisory_unlock_all()')
  try{
    await page.goto(origin+'/chat')
    await l('#chat-token').fill(host.ownerToken);await l('#chat-connect button').click()
    const a=await enqueue('A')
    await approve(a)
    await until(async()=>(await (await call('/'+a.id+'/output')).json()).chunks.length,'first visible output')
    await l('#chat-message').fill('C')
    const [created]=await Promise.all([page.waitForResponse(r=>r.url()===tasks&&r.request().method()==='POST'),l('#chat-send').click()])
    const {task:c}=await created.json()
    await button('批准执行').click()
    await l('#chat-thread').getByText('synthetic',{exact:true}).waitFor()
    const draft='保留尚未发送的草稿'
    await l('#chat-message').fill(draft)
    const remote=await enqueue('E')
    await approve(remote)
    await until(async()=>await state(remote.id)==='running','third live handle')
    const b=await enqueue('B')
    await root.query('SELECT pg_advisory_lock(19137)')
    await root.query(`CREATE FUNCTION hold_receipt() RETURNS trigger AS $$
      BEGIN PERFORM pg_advisory_xact_lock(19137); RAISE EXCEPTION 'synthetic receipt loss'; END; $$ LANGUAGE plpgsql;
      CREATE TRIGGER hold_one BEFORE INSERT ON rundo_runtime_output FOR EACH ROW
      WHEN (NEW.task_id='${b.id}') EXECUTE FUNCTION hold_receipt();`)
    await approve(b)
    await until(async()=>(await root.query("SELECT 1 FROM pg_locks WHERE locktype='advisory' AND objid=19137 AND NOT granted")).rows.length,'held output')
    assert.equal((await call('/'+a.id+'/cancel',{})).status,200)
    await stopped(a.id)
    assert.equal((await root.query("SELECT 1 FROM pg_locks WHERE locktype='advisory' AND objid=19137 AND NOT granted")).rows.length,1)
    await release()
    await l('#chat-write-fault').waitFor()
    assert.equal((await fetch(origin+'/healthz')).status,503)
    assert.equal((await call('',{messageId:randomUUID(),text:'D'})).status,503)
    assert.ok(await l('#chat-send').isDisabled())
    assert.doesNotMatch(await l('#chat-thread').innerText(),/可以发新的任务/)
    assert.equal(await l('#chat-message').inputValue(),draft)
    assert.ok(await button('请求取消').isEnabled())
    if(shots){
      await mkdir(shots,{recursive:true})
      await page.screenshot({path:join(shots,'recovery-375.png')})
    }
    await button('请求取消').click()
    await stopped(c.id)
    await l('#chat-thread').getByText('任务已取消。',{exact:true}).waitFor()
    const other=new PostgresRuntimeRepository(transactionPort(root))
    assert.equal((await other.flagCancel(owner,remote.id)).state,'cancel_requested')
    await stopped(remote.id)
    assert.equal(await l('#chat-message').inputValue(),draft)
    assert.equal(browserPosts,1)
    assert.notEqual(await state(b.id),'succeeded')
    const wire=await readFile(join(dir,'wire'),'utf8')
    assert.equal(wire.match(/prompt-/g)?.length,4)
    assert.equal(wire.match(/cancel-A/g)?.length,1)
    assert.equal(wire.match(/cancel-C/g)?.length,1)
    assert.equal(wire.match(/cancel-E/g)?.length,1)
    assert.deepEqual(faults,[])
    console.log(JSON.stringify({info,started:4,confirmedStops:3,beforeUnlock:true,afterRollback:true,secondConnection:true,
      newWorkBlocked:true,browserPosts,draftPreserved:true,failedOutputReportedAsSuccess:false}))
  }finally{
    await release()
    await context.close()
    await listener.close()
    host.close()
    await pg.end()
  }
}
try{await privatePostgres(process.argv[2],args=>temp(dir=>exercise(dir,args)))}finally{await browser.close()}
