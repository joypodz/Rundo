import {readFile,realpath,writeFile} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {pinCodexFile} from '../../../packages/agent-drivers/src/node/codex-launch.ts';
import {directoryLab} from './directory.ts';

/** Locked ACP bridge and an isolated synthetic app-server. No account or tools. */
export async function composerCodex(askCommand=false){
  const lab=await directoryLab();
  const adapter=pinCodexFile(await realpath('node_modules/@agentclientprotocol/codex-acp/dist/index.js'),'adapter');
  const runner=join(lab.dir,'synthetic-codex.mjs'),log=join(lab.dir,'methods'),policy=join(lab.dir,'policy');
  const fixture=new URL('../native-codex-app-server.mjs',import.meta.url).href;
  await writeFile(runner,'#!/usr/bin/env node\nimport {syntheticAppServer} from '+JSON.stringify(fixture)+
    ';\nawait syntheticAppServer('+JSON.stringify(log)+','+JSON.stringify(policy)+',undefined,false,true,'+askCommand+',true);\n',{mode:0o700});
  const native=pinCodexFile(runner,'native');
  const config={...lab.config,agent:{...lab.config.agent,label:'Codex',args:[adapter.path],
    searchPath:[dirname(lab.config.agent.executable)],codexLaunch:{adapter,native}}};
  const server=await lab.start(config);
  const lines=async(path:string)=>(await readFile(path,'utf8').catch(()=>'')).split('\n').filter(Boolean);
  return {lab,server,config,policies:async()=>(await lines(policy)).map(s=>JSON.parse(s)),methods:()=>lines(log),
    async close(){await server.close();await lab.close();}};
}
