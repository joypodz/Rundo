import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {fileURLToPath} from 'node:url';
import {expect,it} from 'vitest';
import {JsonLineRpc} from '../../packages/agent-drivers/src/transport/json-line-rpc.ts';

it('exchanges real NDJSON bytes with a synthetic ACP stdio process',async()=>{
  const entry=fileURLToPath(new URL('../helpers/fake-acp-agent.mjs',import.meta.url));
  const child=spawn(process.execPath,[entry],{shell:false,env:{PATH:''},stdio:['pipe','pipe','ignore']});
  const exited=once(child,'close');
  const rpc=new JsonLineRpc(child.stdout,child.stdin);
  try{
    expect(await rpc.invoke('initialize',{protocolVersion:2},1200))
      .toEqual({protocolVersion:2,agentCapabilities:{}});
    child.stdin.end();
    expect((await exited)[0]).toBe(0);
  }finally{
    rpc.close();
    if(child.exitCode===null&&child.signalCode===null)child.kill();
    await exited.catch(()=>{});
  }
});
