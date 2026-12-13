import {dirname,join} from 'node:path';
import {realpath,writeFile} from 'node:fs/promises';
import {directoryLab} from './directory.ts';
import {pinCodexFile} from '../../../packages/agent-drivers/src/node/codex-launch.ts';

const fixture=new URL('../native-codex-app-server.mjs',import.meta.url).href;

// Use the locked translator, but replace the entire Codex executable.
export async function codexBurstLab(https:boolean,signedIn=true){
  const lab=await directoryLab();
  const adapter=pinCodexFile(await realpath('node_modules/@agentclientprotocol/codex-acp/dist/index.js'),'adapter');
  const log=join(lab.dir,'methods'),runner=join(lab.dir,'synthetic.mjs');
  await writeFile(runner,'#!/usr/bin/env node\nimport {syntheticAppServer} from '+JSON.stringify(fixture)+
    ';\nawait syntheticAppServer('+JSON.stringify(log)+',undefined,'+JSON.stringify(lab.dir)+','+https+','+signedIn+');\n',{mode:0o700});
  const native=pinCodexFile(runner,'native');
  const config={...lab.config,additionalAgents:undefined,agent:{...lab.config.agent,args:[adapter.path],
    codexLaunch:{adapter,native,...(https?{transport:'openai-https' as const}:{})},searchPath:[dirname(lab.config.agent.executable)]}};
  return {lab,config,log,adapter,native};
}
