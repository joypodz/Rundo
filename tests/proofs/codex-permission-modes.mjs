// Protocol compatibility probe, not an approval or sandbox implementation.
// The far side is a synthetic app-server with no tools, account or provider.
import assert from 'node:assert/strict'
import {realpath,readFile,writeFile} from 'node:fs/promises'
import {join,dirname} from 'node:path'
import {randomUUID} from 'node:crypto'
import {temp,until} from '../helpers/runtime-proof/base.mjs'
import {pinCodexFile} from '../../packages/agent-drivers/src/node/codex-launch.ts'
import {withLocalAcpV2,allowsAcpSession,prepareAcpEcho} from '../../packages/agent-drivers/src/node/acp-stdio.ts'

const adapter=pinCodexFile(await realpath('node_modules/@agentclientprotocol/codex-acp/dist/index.js'),'adapter')
const executable=await realpath(process.execPath)
const fixture=new URL('../helpers/native-codex-app-server.mjs',import.meta.url).href
const findMode=list=>list.find(row=>row.configId==='mode')

async function verify([mode,reviewer,sandbox]){
  await temp(async cwd=>{
    const runner=join(cwd,'synthetic-codex.mjs'),log=join(cwd,'methods'),policy=join(cwd,'policy')
    await writeFile(runner,'#!/usr/bin/env node\nimport {syntheticAppServer} from '+JSON.stringify(fixture)+
      ';\nawait syntheticAppServer('+JSON.stringify(log)+','+JSON.stringify(policy)+');\n',{mode:0o700})
    const native=pinCodexFile(runner,'native')
    const agent={executable,cwd,args:[adapter.path],searchPath:[dirname(executable)],codexLaunch:{adapter,native}}
    await withLocalAcpV2(agent,10_000,undefined,async(ctx,init,stop,admission,observeAuth)=>{
      assert.ok(await allowsAcpSession(ctx,init,stop,observeAuth))
      const rpc={cancellationSignal:admission,stopWaitingOnCancel:true}
      const session=await ctx.buildSession({cwd,additionalDirectories:[],mcpServers:[]}).start(rpc)
      try{
        // Production sets a fixed title to avoid a second turn for title generation.
        await prepareAcpEcho(agent,ctx,init,session.sessionId,admission)
        const initial=findMode(session.configOptions)
        assert.ok(initial?.options.some(option=>option.value===mode))
        const result=await session.setConfigOption({configId:'mode',type:'id',value:mode},rpc)
        assert.equal(findMode(result.configOptions)?.currentValue,mode)
        assert.equal(findMode(session.configOptions)?.currentValue,mode)
        await session.prompt('Only a synthetic check',{...rpc,idempotencyKey:randomUUID()})
        await until(async()=>readFile(policy,'utf8').catch(()=>''),'missing synthetic turn')
      }finally{session.dispose()}
    },undefined,()=>true)
    const methods=(await readFile(log,'utf8')).trim().split('\n')
    assert.equal(methods.filter(s=>s==='turn/start').length,1)
    const sent=JSON.parse(await readFile(policy,'utf8'))
    assert.deepEqual(sent,{policy:'on-request',reviewer,sandbox,network:false})
    console.log(JSON.stringify({mode,...sent,synthetic:true}))
  })
}
for(const entry of [['read-only','user','readOnly'],['workspace-write','user','workspaceWrite'],['agent','auto_review','workspaceWrite']])
  await verify(entry)
