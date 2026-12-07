import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { Executor } from '../core/contracts.ts';
import { taskCheckout, taskPrompt } from './task-workspace.ts';

type JsonRpc = { jsonrpc:'2.0'; id?: string|number; method?:string; params?:any;
  result?:any; error?:{code:number;message:string} };
const version=1;
const SAFE_ENV=new Set(['PATH','HOME','USER','LANG','LC_ALL','TMPDIR','XDG_CONFIG_HOME','XDG_DATA_HOME','XDG_CACHE_HOME','QODER_PERSONAL_ACCESS_TOKEN']);

function runPrompt(binary:string,cwd:string,prompt:string,signal:AbortSignal,onSession:(id:string)=>void) {
  signal.throwIfAborted();
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>SAFE_ENV.has(k)));
  // The operator must provide OS isolation. These flags are defense in depth, not a sandbox.
  const child=spawn(binary,['--acp','--permission-mode','default','--disallowed-tools','Bash','WebFetch','WebSearch'],{
    cwd,env,stdio:['pipe','pipe','pipe'],detached:true
  });
  return new Promise<string>((resolve,reject)=>{
    const lines=createInterface({input:child.stdout,crlfDelay:Infinity});
    let sessionId:string|undefined,summary='',complete=false,stopped=false,approvalDenied=false;
    let result:{value?:string;error?:Error}|undefined;
    let force:ReturnType<typeof setTimeout>|undefined, cancelDeadline:ReturnType<typeof setTimeout>|undefined;
    let diagnostic='',tail='';
    const send=(msg:Omit<JsonRpc,'jsonrpc'>)=>{if(!child.stdin.destroyed&&!child.stdin.writableEnded)child.stdin.write(JSON.stringify({jsonrpc:'2.0',...msg})+'\n');};
    const stopProcess=()=>{
      if(force || !child.pid)return;
      try{process.kill(-child.pid,'SIGTERM');}catch{}
      force=setTimeout(()=>{try{process.kill(-child.pid!,'SIGKILL');}catch{}},900);
      force.unref();
    };
    const finish=(error?:Error)=>{
      if(complete)return;
      complete=true;result=error?{error}:{value:summary};
      child.stdin.end();
      stopProcess();
    };
    const stop=()=>{
      if(complete)return;
      if(sessionId&&!stopped){stopped=true;send({method:'session/cancel',params:{sessionId}});}
      cancelDeadline??=setTimeout(()=>finish(new Error('Qoder 取消超时，已停止本地进程')),1500);
    };
    const inspect=(s:string)=>{
      if(/auth.required|not logged in|invalid.*token|unauthorized/i.test(s))diagnostic='Qoder 缺少可用的本地登录。';
    };
    child.stdin.on('error',()=>{});
    child.stderr.on('data',chunk=>{const text=tail+chunk.toString();inspect(text);tail=text.slice(-160);});
    child.once('error',(e:NodeJS.ErrnoException)=>{
      finish(new Error(e.code==='ENOENT'?'当前执行机没有 Qoder CLI。':'无法启动本地 Qoder。'));
    });
    child.once('close',()=>{
      lines.close();signal.removeEventListener('abort',stop);
      if(cancelDeadline)clearTimeout(cancelDeadline);
      if(force){try{if(child.pid)process.kill(-child.pid,'SIGKILL');}catch{}clearTimeout(force);}
      if(result?.value)resolve(result.value);
      else reject(result?.error||new Error(diagnostic||'Qoder 在返回结果之前退出。'));
    });
    lines.on('line',line=>{
      if(complete)return;
      if(line.length>2_000_000){finish(new Error('Qoder ACP 事件过大'));return;}
      let msg:JsonRpc;
      try{msg=JSON.parse(line);}catch{return;}
      if(!msg || typeof msg!=='object'||msg.jsonrpc!=='2.0')return;
      try{
        if(msg.method && msg.id!==undefined){
          if(msg.method==='session/request_permission'){
            approvalDenied=true;
            send({id:msg.id,result:{outcome:{outcome:'cancelled'}}});
            cancelDeadline??=setTimeout(()=>finish(new Error('Qoder 请求了交互权限，未获批准。')),1500);
          } else {
            send({id:msg.id,error:{code:-32601,message:'Client capability not available'}});
          }
          return;
        }
        if(msg.error){inspect(msg.error.message||'');finish(new Error(diagnostic||'Qoder 拒绝了 ACP 请求。'));return;}
        if(msg.id===1){
          if(msg.result?.protocolVersion!==version){finish(new Error('Qoder ACP 协议版本不兼容。'));return;}
          if(signal.aborted){finish(new Error('执行已取消'));return;}
          send({id:2,method:'session/new',params:{cwd,mcpServers:[]}});
        }else if(msg.id===2){
          sessionId=msg.result?.sessionId;
          if(typeof sessionId!=='string'||!sessionId){finish(new Error('Qoder 未返回会话 ID'));return;}
          onSession(sessionId.slice(0,256));
          if(signal.aborted){finish(new Error('执行已取消'));return;}
          send({id:3,method:'session/prompt',params:{sessionId,prompt:[{type:'text',text:prompt}]}});
        }else if(msg.method==='session/update' && sessionId && msg.params?.sessionId===sessionId){
          const update=msg.params.update;
          if(update?.sessionUpdate==='agent_message_chunk' && update.content?.type==='text' && typeof update.content.text==='string'){
            summary=(summary+update.content.text).slice(0,24000);
          }
        }else if(msg.id===3){
          if(signal.aborted){finish(new Error('执行已取消'));return;}
          if(approvalDenied){finish(new Error('Qoder 请求了交互权限，未获批准。'));return;}
          if(msg.result?.stopReason!=='end_turn'||!summary.trim()){finish(new Error('Qoder 未正常结束或没有返回结果。'));return;}
          finish();
        }
      }catch{finish(new Error('Qoder ACP 事件无法处理。'));}
    });
    signal.addEventListener('abort',stop,{once:true});
    if(signal.aborted)stop();
    else send({id:1,method:'initialize',params:{protocolVersion:version,clientCapabilities:{},clientInfo:{name:'rundo',title:'Rundo',version:'0.1.0'}}});
  });
}

export function qoderExecutor(repo:string,stateDir:string,binary='qoder',isolated=false):Executor {
  return {
    capabilities:{cancellation:true,interactiveApproval:false,resume:false},
    async run(task,{signal,onSession}) {
      if(!isolated)throw new Error('Qoder 仅允许在已配置操作系统隔离的本地 Runner 上运行。');
      const {tree,deliver}=await taskCheckout(repo,stateDir,task.id,signal);
      const result=await runPrompt(binary,tree,taskPrompt(task),signal,onSession);
      signal.throwIfAborted();
      return deliver(result);
    }
  };
}
