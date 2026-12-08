import {lstatSync} from 'node:fs';
import {lstat,open,realpath} from 'node:fs/promises';
import {isAbsolute,join,parse} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {z} from 'zod';
import {readLocalToken} from '@rundo/protocol/local-token';
import type {LocalAgent,WorkspaceGrant} from '@rundo/agent-drivers/node';
import {createRuntimeApp} from './runtime-app.ts';
import {listenRuntimeLoopback} from './runtime-loopback.ts';

const invalid=()=>Error('本机生产运行端配置无效');
const control=/[\x00-\x1f\x7f]/;
const localPath=z.string().max(4096).refine(x=>isAbsolute(x)&&!control.test(x)&&parse(x).root!==x);
const identifier=z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/);
const definitions=z.strictObject({
  directory:localPath,owner:identifier,tenant:identifier,port:z.number().int().min(0).max(65_535),readApproval:z.boolean().optional(),orchestration:z.boolean().optional(),
  agent:z.strictObject({workspace:identifier,root:localPath,executable:localPath,
    args:z.array(z.string().max(1024).refine(x=>!control.test(x))).max(24)}),
});
type LocalRuntimeConfig=z.input<typeof definitions>;

async function openPrivateDb(dir:string){
  const file=join(dir,'runtime.sqlite');
  try{
    const placeholder=await open(file,'wx',0o600);await placeholder.close();
  }catch(error){
    if(!(error instanceof Error&&'code' in error&&error.code==='EEXIST'))throw invalid();
  }
  const check=await lstat(file);
  if(!check.isFile()||check.uid!==process.getuid?.()||(check.mode&0o077)!==0||check.nlink!==1)throw invalid();
  return new DatabaseSync(file);
}

/** Explicit operator entry with a fixed local Agent and one enrolled physical workspace. */
export async function startLocalRuntime(config:LocalRuntimeConfig){
  const parsed=definitions.safeParse(config);
  if(!parsed.success||process.getuid===undefined)throw invalid();
  const {directory,owner,tenant,port,agent:entry}=parsed.data;
  if(await realpath(entry.root)!==entry.root||await realpath(entry.executable)!==entry.executable)throw invalid();
  const [rootIdentity,agentIdentity]=await Promise.all([
    lstat(entry.root,{bigint:true}),lstat(entry.executable,{bigint:true}),
  ]);
  if(!rootIdentity.isDirectory()||!agentIdentity.isFile())throw invalid();
  const identity=Object.freeze({tenant,actor:owner});
  const agent:LocalAgent=Object.freeze({executable:entry.executable,args:Object.freeze([...entry.args]),cwd:entry.root});
  const grant:WorkspaceGrant=Object.freeze({owner,workspace:entry.workspace,root:entry.root});
  const ownerToken=await readLocalToken(directory);
  const db=await openPrivateDb(directory);
  let active=true;
  function current(){
    if(!active)return false;
    try{
      const workspace=lstatSync(agent.cwd,{bigint:true}),executable=lstatSync(agent.executable,{bigint:true});
      return workspace.isDirectory()&&executable.isFile()&&workspace.dev===rootIdentity.dev&&workspace.ino===rootIdentity.ino&&
        executable.dev===agentIdentity.dev&&executable.ino===agentIdentity.ino;
    }catch{return false;}
  }
  try{
    const runtime=createRuntimeApp({db,ownerToken,owner:identity,driverId:'local-acp',enableReadReview:parsed.data.readApproval===true,
      orchestration:parsed.data.orchestration===true?{workspace:grant.workspace}:undefined,hooks:{
      // Neither HTTP input nor tool output can change the executable, arguments or physical workspace.
      async bind(who){return who.tenant===tenant&&who.actor===owner&&current()?{agent,grant,current}:undefined;},
      onText(){},
      async reconcileResult(_request,evidence){
        // The driver also requires a delivered cancel for this exact session before accepting it.
        if(evidence.stopReason==='cancelled')return {state:'cancelled'};
      },
    }});
    const listener=await listenRuntimeLoopback(runtime,port);
    let closing:Promise<void>|undefined;
    return Object.freeze({url:listener.url,close(){
      active=false;
      return closing??=listener.close().finally(()=>db.close());
    }});
  }catch(error){db.close();throw error;}
}
