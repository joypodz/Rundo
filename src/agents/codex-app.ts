import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { Executor } from '../core/contracts.ts';
import { codexEnv } from './codex-env.ts';
import { taskCheckout, taskPrompt } from './task-workspace.ts';

type Rpc = { id?: number|string; method?: string; params?: any; result?: any; error?: { code?:number; message?: string } };

function runTurn(binary:string,cwd:string,prompt:string,signal:AbortSignal,onSession:(id:string)=>void) {
  signal.throwIfAborted();
  const child=spawn(binary,['app-server','--listen','stdio://','-c','sandbox_workspace_write.network_access=false'],
    {cwd,env:codexEnv(),stdio:['pipe','pipe','pipe'],detached:true});
  return new Promise<string>((resolve,reject)=>{
    const lines=createInterface({input:child.stdout,crlfDelay:Infinity});
    let threadId:string|undefined,turnId:string|undefined, summary='', activeItem:string|undefined, done=false, abortSent=false;
    let outcome:{summary?:string;error?:Error}|undefined;
    let interruptDeadline:ReturnType<typeof setTimeout>|undefined, kill:ReturnType<typeof setTimeout>|undefined;
    let stderrTail='', diagnostic='';
    const inspect=(s:string)=>{
      if(/read-only file system|\bEROFS\b/i.test(s)) diagnostic='App Server 启动失败：运行环境的文件系统是只读的。';
      else if(!diagnostic && /app-server socket directory.*0700/i.test(s)) diagnostic='App Server 无法使用沙箱所需的私有套接字目录。';
      else if(!diagnostic && /not logged in|unauthorized|invalid api key/i.test(s)) diagnostic='App Server 需要有效的本地 Codex 登录。';
    };
    const stopProcess=()=>{
      if(!child.pid || kill)return;
      try{process.kill(-child.pid,'SIGTERM');}catch{}
      kill=setTimeout(()=>{try{process.kill(-child.pid!,'SIGKILL');}catch{}},900);
      kill.unref();
    };
    const finish=(error?:Error)=>{
      if(done)return;
      done=true;
      outcome=error?{error}:{summary};
      if(interruptDeadline)clearTimeout(interruptDeadline);
      child.stdin.end();
      stopProcess();
    };
    const send=(msg:Rpc)=>{if(!child.stdin.destroyed && !child.stdin.writableEnded)child.stdin.write(JSON.stringify(msg)+'\n');};
    const stopTurn=()=>{
      if(done)return;
      if(threadId && turnId && !abortSent) {
        abortSent=true;
        send({id:4,method:'turn/interrupt',params:{threadId,turnId}});
      }
      interruptDeadline??=setTimeout(()=>finish(new Error('App Server 取消超时，已停止本地进程')),1500);
    };
    child.stdin.on('error',()=>{});
    child.stderr.on('data',chunk=>{const s=stderrTail+chunk.toString();inspect(s);stderrTail=s.slice(-180);});
    child.once('error',e=>{signal.removeEventListener('abort',stopTurn);reject(e);});
    child.once('close',()=>{
      lines.close();
      signal.removeEventListener('abort',stopTurn);
      if(interruptDeadline)clearTimeout(interruptDeadline);
      if(kill){try{if(child.pid)process.kill(-child.pid,'SIGKILL');}catch{}clearTimeout(kill);}
      if(outcome?.error)reject(outcome.error);
      else if(outcome?.summary)resolve(outcome.summary);
      else reject(new Error(diagnostic || 'App Server 在返回最终结果前已退出。'));
    });
    lines.on('line',line=>{
      if(done)return;
      if(line.length>2_000_000){finish(new Error('App Server 返回了超限事件'));return;}
      let m:Rpc;
      try{m=JSON.parse(line);}catch{return;}
      if(!m || typeof m!=='object')return;
      try {
        // No hosted interactive approval: reject unhandled server requests, never accept.
        if(m.method && m.id!==undefined){
          send({id:m.id,error:{code:-32601,message:'Interactive server request not supported by Rundo'}});
          finish(new Error('App Server 请求了未接入的交互权限，任务未获批准。'));
          return;
        }
        if(m.error) {
          inspect(m.error.message || '');
          if(m.id===4 && signal.aborted)finish(new Error('无法确认中断，已停止本地进程。'));
          else if(m.id===1 || m.id===2 || m.id===3)finish(new Error(diagnostic || 'App Server 拒绝了初始化或任务请求。'));
          else if(m.method==='error' && diagnostic)finish(new Error(diagnostic));
          return;
        }
        if(m.id===1){
          if(signal.aborted){finish(new Error('执行已取消'));return;}
          send({method:'initialized'});
          send({id:2,method:'thread/start',params:{cwd,approvalPolicy:'never',sandbox:'workspace-write'}});
        }else if(m.id===2){
          threadId=m.result?.thread?.id;
          if(typeof threadId!=='string'){finish(new Error('App Server 未返回线程 ID'));return;}
          onSession(threadId.slice(0,256));
          if(signal.aborted){finish(new Error('执行已取消'));return;}
          send({id:3,method:'turn/start',params:{threadId,cwd,input:[{type:'text',text:prompt,text_elements:[]}],
            approvalPolicy:'never',sandboxPolicy:{type:'workspaceWrite',writableRoots:[cwd],networkAccess:false,excludeTmpdirEnvVar:true,excludeSlashTmp:true}}});
        }else if(m.id===3 || m.method==='turn/started'){
          if(m.params?.threadId && m.params.threadId!==threadId)return;
          if(!threadId)return;
          const id=m.result?.turn?.id??m.params?.turn?.id;
          if(typeof id==='string')turnId=id;
          if(signal.aborted) stopTurn();
        }else if(threadId && turnId && (!m.params?.threadId || m.params.threadId===threadId)) {
          if(m.params?.turnId && m.params.turnId!==turnId)return;
          if(m.method==='item/agentMessage/delta' && typeof m.params?.delta==='string') {
            if(activeItem!==m.params?.itemId){activeItem=m.params?.itemId;summary='';}
            summary=(summary+m.params.delta).slice(0,24000);
          }else if(m.method==='item/completed' && m.params?.item?.type==='agentMessage' && typeof m.params.item.text==='string'){
            summary=m.params.item.text.slice(0,24000);
          }else if(m.method==='turn/completed' && m.params?.turn?.id===turnId){
            if(signal.aborted){finish(new Error('执行已取消'));return;}
            if(m.params.turn.status!=='completed'){
              inspect(m.params?.turn?.error?.message || '');
              finish(new Error(diagnostic || 'App Server 任务未成功结束。'));
            } else if(!summary.trim()) finish(new Error('App Server 未返回最终回复'));
            else finish();
          }
        }
      }catch{finish(new Error('App Server 事件无法处理。'));}
    });
    signal.addEventListener('abort',stopTurn,{once:true});
    if(signal.aborted)stopTurn();
    else send({id:1,method:'initialize',params:{clientInfo:{name:'rundo',title:'Rundo',version:'0.1.0'}}});
  });
}
export function codexAppExecutor(repo:string,stateDir:string,binary='codex'):Executor {
  return {
    capabilities:{cancellation:true,interactiveApproval:false,resume:false},
    async run(task,{signal,onSession}){
      const {tree,deliver}=await taskCheckout(repo,stateDir,task.id,signal);
      const result=await runTurn(binary,tree,taskPrompt(task),signal,onSession);
      signal.throwIfAborted();
      return deliver(result);
    }
  };
}
