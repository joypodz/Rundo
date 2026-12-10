import {execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdir,mkdtemp,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {expect,it,vi} from 'vitest';
import {daemonCommand} from '../../apps/cli/src/daemon/command.ts';
import {readDaemonResponse,replyToDaemonFrame,requestFrame,type DaemonBinding} from '../../apps/cli/src/daemon/ipc-frame.ts';
import {daemonRuntimeStatus} from '../../apps/cli/src/daemon/runtime-bridge.ts';
import {listenUnixDaemonHealth} from '../../apps/cli/src/daemon/unix-ipc.ts';
import {startLocalRuntime} from '../../apps/server/src/runtime/local.ts';
import {initialPromptWithRules} from '../../packages/core/src/index.ts';
import {initLocalToken,readLocalToken} from '../../packages/protocol/src/local/token.ts';

const globalRule='Use metric units.',projectRule='Explain test coverage.',instruction='Review the sample.';
const firstPrompt=initialPromptWithRules(instruction,[{body:globalRule}],[{body:projectRule}]);
const cli=fileURLToPath(new URL('../../apps/cli/src/production-cli.ts',import.meta.url));
const peer=fileURLToPath(new URL('../helpers/acp-v2-live-followup-peer.mjs',import.meta.url));
type Receipt={task:{id:string;state:string;cancellationRequested:boolean}};
const native=process.env.RUNDO_VERIFY_UNIX_SOCKET==='1';

it.skipIf(!['linux','darwin'].includes(process.platform))('binds the CLI submission to the same frozen first-turn rules and separate owner approval as Web',async()=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-cli-rule-')));
  const home=join(root,'home'),workspace=join(root,'work');
  let runtime:Awaited<ReturnType<typeof startLocalRuntime>>|undefined;
  let ipc:Awaited<ReturnType<typeof listenUnixDaemonHealth>>|undefined;
  try{
    await initLocalToken(home);
    await mkdir(join(workspace,'.git','info'),{recursive:true});
    const files=[['AGENTS.md','Existing local instructions'],['.git/info/exclude','Existing local excludes']] as const;
    for(const [path,body] of files)await writeFile(join(workspace,path),body);
    const config={directory:home,tenant:'fixture',owner:'owner',memories:true,port:0,
      agent:{root:workspace,workspace:'sample',executable:await realpath(process.execPath),
        args:[peer,'queue',Buffer.from(firstPrompt).toString('base64')]}};
    runtime=await startLocalRuntime(config);
    const token=await readLocalToken(home);
    const url=runtime.url;
    const serverBinding={directory:home,token,taskStatus:daemonRuntimeStatus(new URL(url).port,token)!};
    if(native)ipc=await listenUnixDaemonHealth(serverBinding);
    const web=(path:string,body?:object)=>fetch(url+'/v1/runtime/tasks'+path,{
      method:body?'POST':'GET',headers:{authorization:'Bearer rundo-owner-'+token,'content-type':'application/json'},
      body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(4000),
    });
    const submit=(id:string,text:string):Promise<Receipt>=>{
      if(native)return new Promise((resolve,reject)=>{
        const p=execFile(process.execPath,[cli,'daemon','task-submit',id],{
          cwd:root,env:{HOME:root,RUNDO_HOME:home,PATH:''},timeout:5000,
        },(error,stdout)=>{try{if(error)throw error;resolve(JSON.parse(stdout));}catch(e){reject(e);}});
        p.stdin!.end(text);
      });
      // Only replace the transport of the IPC bytes. Both frame codecs, token checks,
      // authenticated HTTP bridge, SQLite approval and ACP child remain production code.
      return daemonCommand(['task-submit',id],{RUNDO_DAEMON_DIR:home},{
        prepare:initLocalToken,token:readLocalToken,listen:listenUnixDaemonHealth,
        probe:async()=>{throw Error('unexpected probe');},stopped:async()=>{},stdin:async()=>text,
        async lookup(client:DaemonBinding,key,op,body){
          const reply=await replyToDaemonFrame(Buffer.from(requestFrame(client,key,op,body)),Buffer.from(token),serverBinding,'unix');
          const row=readDaemonResponse(Buffer.from(reply),'unix',key,op);
          if(!row)throw Error('No CLI receipt');
          return row;
        },
      }) as Promise<Receipt>;
    };
    const saved=async(path:string,body:string)=>{
      const res=await web(path,{body});expect(res.status).toBe(201);return (await res.json()).rule.id;
    };
    const globalId=await saved('/memories/global',globalRule),projectId=await saved('/memories',projectRule);
    const key=randomUUID(),{task}=await submit(key,instruction);
    expect(task).toEqual({id:expect.any(String),state:'queued',cancellationRequested:false});
    const read=async()=>(await (await web('/'+task.id)).json()).task;
    const receipt=await read(),approval=receipt.approval;
    expect(receipt.promptReview).toEqual({text:firstPrompt,actionDigest:approval.actionDigest});
    expect(approval.state).toBe('pending');
    expect((await web('/memories/global/'+globalId+'/remove',{})).status).toBe(200);
    expect((await web('/memories/'+projectId+'/remove',{})).status).toBe(200);
    expect((await submit(key,instruction)).task).toEqual(task);
    await expect(submit(key,'changed input')).rejects.toThrow();
    expect((await read()).promptReview).toEqual(receipt.promptReview);
    const decide=(actionDigest:string)=>web('/'+task.id+'/approval',{approvalId:approval.id,actionDigest,decision:'approve'});
    expect((await decide('0'.repeat(64))).status).toBe(409);
    expect((await read()).state).toBe('queued');
    expect((await decide(approval.actionDigest)).status).toBe(200);
    // This stdio peer emits attributed text and end_turn only for the exact first prompt.
    await vi.waitFor(async()=>expect((await read()).state).toBe('succeeded'),{timeout:6000});
    for(const [path,body] of files)expect(await readFile(join(workspace,path),'utf8')).toBe(body);
  }finally{
    try{await ipc?.close();}finally{try{await runtime?.close();}finally{await rm(root,{recursive:true,force:true});}}
  }
});
