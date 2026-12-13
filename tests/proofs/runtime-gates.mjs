// Opt-in, local and serialized. Running from a reference checkout imports that
// checkout's production code via the same four fixture scripts as the candidate.
import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {mkdir,writeFile} from 'node:fs/promises'
import {isAbsolute,join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {parseArgs,promisify} from 'node:util'
import {temp} from '../helpers/runtime-proof/base.mjs'

const {values:options}=parseArgs({options:{
  out:{type:'string'},reference:{type:'boolean'},browser:{type:'boolean'},'pg-bin':{type:'string'}
}})
const folder=options.out,pg=options['pg-bin'],reference=!!options.reference
assert.ok(folder&&isAbsolute(folder),'--out must be an absolute path to a new directory')
assert.ok(!pg||isAbsolute(pg),'--pg-bin must name a trusted local bin directory')
assert.ok(!reference||!pg&&!options.browser,'Reference mode compares only HTTP, cancellation and startup')
const browserEnv={}
if(options.browser){
  for(const name of ['RUNDO_BROWSER_TOOL','RUNDO_BROWSER_EXECUTABLE']){
    const value=process.env[name]
    assert.ok(value&&isAbsolute(value),'Missing '+name)
    browserEnv[name]=value
  }
}
await mkdir(folder,{mode:0o700})
const run=promisify(execFile)
const checks=[],files=[]
const save=async(name,data)=>writeFile(join(folder,name+'.json'),JSON.stringify(data,null,2)+'\n',{flag:'wx',mode:0o600})
const check=(name,value,rule,ok)=>{
  assert.ok(Number.isFinite(value),'Missing measurement for '+name)
  checks.push({name,value,rule,pass:ok})
}
async function measure(name,script,args=[],browser=false){
  console.error('Measuring',name)
  const file=fileURLToPath(new URL(script+'.mjs',import.meta.url))
  const data=await temp(async home=>{
    const env={HOME:home,PATH:process.env.PATH,TMPDIR:home,LANG:'C.UTF-8',...(browser?browserEnv:{})}
    const {stdout}=await run(process.execPath,[file,...args.map(String)],{env,maxBuffer:16*1024*1024})
    return JSON.parse(stdout)
  })
  await save(name,data)
  files.push(name)
  return data
}
const ceiling=(name,value,ms)=>check(name,value,'< '+ms+' ms',value<ms)
const listBudget=(name,value)=>check(name,value,'<= 50 ms',value<=50)
function scan(prefix,rows){
  for(const row of rows)ceiling(prefix+' '+row.name+' p95',row.p95,10)
}
function menu(prefix,rows){
  for(const row of rows){
    ceiling(prefix+' '+row.name+' p95',row.p95,5)
    check(prefix+' '+row.name+' size',row.bytes,'<= 2048 B',row.bytes<=2048)
  }
}
const started=new Date().toISOString()
for(const journal of ['default','wal']){
  const result=await measure(journal,'workload',[1,50,20,50000,journal,'stress','--strict'])
  const [group]=result.groups
  assert.equal(group.history,50000)
  assert.equal(group.post.n+group.get.n+group.errors,1100)
  check(journal+' errors',group.errors,'= 0',group.errors===0)
  listBudget(journal+' submit p95',group.post.p95)
  ceiling(journal+' submit p99',group.post.p99,150)
  listBudget(journal+' list p95',group.get.p95)
}
const stop=await measure('stop','control-latency',[100,180])
const start=await measure('start','start-latency',[30,650])
assert.equal(stop.n,100);assert.equal(start.n,30)
ceiling('cancel observed p95',stop.peer.p95,100)
check('cancel before release',stop.early,'= 100',stop.early===100)
check('independent start before release',start.early,'= 30',start.early===30)
if(!reference){
  const workload=await measure('work','work-index')
  scan('SQLite candidates',workload.results.filter(row=>!row.name.startsWith('menu-')))
  menu('SQLite menu',workload.results.filter(row=>row.name.startsWith('menu-')).map(row=>({
    ...row,bytes:row.name.endsWith('-pinned')?workload.pinnedBytes:workload.bytes
  })))
  const activity=await measure('pages','activity-pages')
  for(const row of activity.rows)listBudget('SQLite '+row.name+' p95',row.p95)
  const streams=await measure('idle','stream-idle')
  assert.equal(streams.idle.unrelatedHints,20000)
  assert.equal(streams.closed,4)
  const visits=Math.max(...streams.idle.readPasses)
  check('idle reads per stream',visits,'< 16',visits<16)
  const inbox=await measure('inbox','inbox-sources',pg?[pg]:[])
  for(const [db,data] of [['SQLite',inbox.sqlite],['PostgreSQL',inbox.postgres]]){
    if(data)for(const row of data.rows)listBudget(db+' inbox '+row.name+' p95',row.p95)
  }
  if(pg){
    const race=await measure('grants','postgres-grants',[pg,50])
    for(const field of ['oneReceipt','oneClaim','oneSpend','oneOpinion'])check(field,race[field],'= 50',race[field]===50)
    const pgWork=await measure('pg-work','postgres-work',[pg])
    scan('PostgreSQL candidates',pgWork.rows)
    const pgActivity=await measure('pg-pages','postgres-activity',[pg])
    for(const row of pgActivity.rows)listBudget('PostgreSQL '+row.name+' p95',row.p95)
    const catalog=await measure('menu','extension-menu',[pg])
    menu('SQLite large menu',catalog.rows)
    menu('PostgreSQL large menu',catalog.postgres.rows)
  }
  if(options.browser)await measure('browser','web-latency',[36],true)
}
const summary={reference,started,ended:new Date().toISOString(),node:process.version,sqlite:process.versions.sqlite,
  platform:process.platform,arch:process.arch,postgres:!!pg,browser:!!options.browser,files,checks}
await save('summary',summary)
const misses=checks.filter(c=>!c.pass)
console.log(JSON.stringify({reference,files,checks:checks.length,misses}))
if(misses.length&&!reference)process.exitCode=1
