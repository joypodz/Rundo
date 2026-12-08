import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {access,lstat,realpath} from 'node:fs/promises';
import {constants} from 'node:fs';
import {isAbsolute} from 'node:path';
import {Readable,Writable} from 'node:stream';
import {client,methods,ndJsonStream,PROTOCOL_VERSION} from '@agentclientprotocol/sdk/experimental/v2';

type LocalAgent=Readonly<{executable:string;args:readonly string[];cwd:string}>;
const invalid=()=>Error('ACP 启动配置无效');
const control=/[\x00-\x1f\x7f]/;

/** Handshake against an explicitly selected local executable; never discovers or runs credentials. */
export async function inspectLocalAcpV2(option:LocalAgent,signal?:AbortSignal){
  if(!isAbsolute(option.executable)||!isAbsolute(option.cwd)||control.test(option.executable)||control.test(option.cwd)||
     !Array.isArray(option.args)||option.args.length>24||option.args.some(x=>typeof x!=='string'||x.length>1024||control.test(x)))
    throw invalid();
  const args=[...option.args];
  if(await realpath(option.executable)!==option.executable||await realpath(option.cwd)!==option.cwd||
    !(await lstat(option.executable)).isFile()||!(await lstat(option.cwd)).isDirectory())throw invalid();
  await access(option.executable,constants.X_OK);
  const deadline=AbortSignal.timeout(3000);
  const stop=signal?AbortSignal.any([signal,deadline]):deadline;
  stop.throwIfAborted();
  const child=spawn(option.executable,args,{cwd:option.cwd,shell:false,windowsHide:true,
    stdio:['pipe','pipe','ignore'],env:{PATH:'',LANG:'C.UTF-8'}});
  const closed=once(child,'close').catch(()=>[]);
  const terminate=()=>{if(child.exitCode===null&&child.signalCode===null)child.kill();};
  stop.addEventListener('abort',terminate,{once:true});
  try{
    const protocol=client({name:'rundo'});
    protocol.onRequest(methods.client.session.requestPermission,()=>({outcome:{outcome:'cancelled'}}));
    const stream=ndJsonStream(Writable.toWeb(child.stdin),Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>,
      {maxMessageBytes:64*1024});
    return await protocol.connectWith(stream,async ctx=>{
      const response=await ctx.request(methods.agent.initialize,{
        protocolVersion:PROTOCOL_VERSION,info:{name:'rundo',version:'0.1.0'},capabilities:{},
      },{cancellationSignal:stop,stopWaitingOnCancel:true});
      stop.throwIfAborted();
      if(response.protocolVersion!==PROTOCOL_VERSION||PROTOCOL_VERSION!==2)throw Error('本地 Agent 不支持 ACP v2');
      return {protocolVersion:2 as const,authenticationChecked:false as const};
    });
  }finally{
    stop.removeEventListener('abort',terminate);
    terminate();
    const kill=setTimeout(()=>{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');},500);
    try{await closed;}finally{clearTimeout(kill);}
  }
}
