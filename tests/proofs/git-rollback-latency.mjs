// Opt-in. Only touches new disposable Git repositories. Runs this checkout's
// rollback implementation, optionally interleaved with a trusted reference tree.
import assert from 'node:assert/strict'
import child,{execFileSync} from 'node:child_process'
import {readFileSync,writeFileSync} from 'node:fs'
import {syncBuiltinESMExports} from 'node:module'
import {isAbsolute,join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {parseArgs} from 'node:util'
import {round,stats,temp} from '../helpers/runtime-proof/base.mjs'

const options=parseArgs({options:{reference:{type:'string'},rounds:{type:'string'}}}).values
const n=Number(options.rounds??6),reference=options.reference
assert.ok(Number.isSafeInteger(n)&&n>0&&n<=50)
assert.ok(reference===undefined||isAbsolute(reference),'--reference must be a trusted, absolute checkout path')
const sources=[...(reference?[['reference',reference]]:[]),['current',process.cwd()]]
const run=await temp(async home=>{
  // No inherited Git config, credential or index. Count real child invocations
  // from the driver only. Do not include fixture creation or assertion helpers.
  const path='/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin'
  const env={PATH:path,HOME:home,LANG:'C',GIT_TERMINAL_PROMPT:'0'}
  const oldHome=process.env.HOME,oldXdg=process.env.XDG_CONFIG_HOME
  process.env.HOME=home;process.env.XDG_CONFIG_HOME=home
  let counts
  const spawn=child.spawnSync
  child.spawnSync=(command,args,...rest)=>{
    if(command==='git'&&counts){
      counts.total++
      const op=args[args.indexOf('--no-pager')+1]
      counts[op]=(counts[op]??0)+1
    }
    return spawn(command,args,...rest)
  }
  syncBuiltinESMExports()
  try{
    const sample=async (label,directory,iteration)=>{
      const {gitRollbackCommand,reviewAutomaticGitRollback}=await import(
        pathToFileURL(join(directory,'packages/agent-drivers/src/node/git-rollback.ts')).href)
      return temp(async root=>{
        const git=(...args)=>execFileSync('git',args,{cwd:root,env,encoding:'utf8'})
        const cli=(...args)=>gitRollbackCommand(args,root)
        const main=join(root,'main.txt')
        git('init','-q');git('config','user.name','Local Tests');git('config','user.email','tests@example.invalid')
        writeFileSync(main,'original\n');writeFileSync(join(root,'other.txt'),'other\n')
        git('add','--all');git('commit','-qm','base')
        const head=git('rev-parse','HEAD')
        writeFileSync(main,'user edit\n')
        const detail={}
        counts={total:0}
        const timed=(name,f)=>{
          const prior=counts.total,t=performance.now(),value=f()
          detail[name]={processes:counts.total-prior,ms:round(performance.now()-t)}
          return value
        }
        const start=performance.now()
        timed('snapshot',()=>cli('snapshot','job1'))
        writeFileSync(main,'worker\n')
        timed('seal',()=>cli('seal','job1'))
        timed('owner',()=>assert.throws(()=>reviewAutomaticGitRollback(root,'job1'),/没有自动快照/))
        const code=timed('preview',()=>cli('preview','job1').confirmation)
        assert.match(code,/^[0-9a-f]{64}$/)
        timed('wrong',()=>assert.throws(()=>cli('apply','job1','--confirm','0'.repeat(64)),/不匹配/))
        assert.equal(readFileSync(main,'utf8'),'worker\n')
        assert.equal(timed('recheck',()=>cli('preview','job1').confirmation),code)
        timed('apply',()=>cli('apply','job1','--confirm',code))
        assert.equal(readFileSync(main,'utf8'),'user edit\n')
        const result={label,iteration,ms:round(performance.now()-start),calls:counts,detail}
        counts=undefined
        assert.equal(git('rev-parse','HEAD'),head)
        assert.equal(git('stash','list'),'')
        assert.equal(git('diff','--cached'),'')
        return result
      })
    }
    const trials=[]
    for(let i=0;i<n;i++)for(const [label,dir] of i%2?sources.toReversed():sources)trials.push(await sample(label,dir,i))
    return {
      node:process.version,git:execFileSync('git',['--version'],{env,encoding:'utf8'}).trim(),
      groups:sources.map(([label])=>{
        const rows=trials.filter(r=>r.label===label)
        assert.equal(new Set(rows.map(r=>r.calls.total)).size,1)
        return {label,processes:rows[0].calls.total,total:stats(rows.map(r=>r.ms)),
          preview:stats(rows.map(r=>r.detail.preview.ms)),apply:stats(rows.map(r=>r.detail.apply.ms))}
      }),trials,
    }
  }finally{
    child.spawnSync=spawn;syncBuiltinESMExports()
    if(oldHome===undefined)delete process.env.HOME;else process.env.HOME=oldHome
    if(oldXdg===undefined)delete process.env.XDG_CONFIG_HOME;else process.env.XDG_CONFIG_HOME=oldXdg
  }
})
console.log(JSON.stringify(run))
