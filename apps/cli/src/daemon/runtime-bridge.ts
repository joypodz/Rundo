import {request} from 'node:http';

const phases=['queued','submitting','running','cancel_requested','succeeded','failed','cancelled'] as const;
type Phase=typeof phases[number];
export type LocalTaskOperation='status'|'cancel'|'submit';
export type LocalTaskStatus=Readonly<{id:string;state:Phase;cancellationRequested:boolean}>;
export const localTaskId=(value:unknown):value is string=>typeof value==='string'&&
  /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);

export const localTaskPrompt=(value:unknown):value is string=>typeof value==='string'&&Boolean(value.trim())&&
  Buffer.byteLength(value)<=12_000&&!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value);

export function readLocalTaskStatus(value:unknown,id?:string):LocalTaskStatus|undefined{
  if(!value||typeof value!=='object'||!('id' in value)||!localTaskId(value.id)||(id!==undefined&&value.id!==id)||
    !('state' in value)||!phases.includes(value.state as Phase)||
    !('cancellationRequested' in value)||typeof value.cancellationRequested!=='boolean')return;
  return Object.freeze({id:value.id,state:value.state as Phase,cancellationRequested:value.cancellationRequested});
}

export type LocalLaunchGrant=Readonly<{approvalId:string;actionDigest:string}>;
export function localLaunchGrant(value:unknown):value is LocalLaunchGrant{
  return !!value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===2&&
    'approvalId' in value&&localTaskId(value.approvalId)&&'actionDigest' in value&&
    typeof value.actionDigest==='string'&&/^[a-f0-9]{64}$/.test(value.actionDigest);
}

function runtimeTarget(port:string,token:string){
  if(!/^[1-9][0-9]{0,4}$/.test(port)||Number(port)>65535)throw Error('本机运行端端口无效');
  if(!/^[a-f0-9]{64}$/.test(token))throw Error('本机运行端令牌无效');
  return {port:Number(port),authorization:'Bearer rundo-owner-'+token};
}
type RuntimeTarget=ReturnType<typeof runtimeTarget>;
type LocalReceipt={status:number;body?:Record<string,unknown>};
function localRequest(target:RuntimeTarget,path:string,contents?:object,post=contents!==undefined):Promise<LocalReceipt|undefined>{
  return new Promise(resolve=>{
    let timer:ReturnType<typeof setTimeout>|undefined;
    const done=(receipt?:LocalReceipt)=>{clearTimeout(timer);resolve(receipt);};
    // Direct IPv4 loopback ignores HTTP proxy settings and never follows redirects.
    const body=contents===undefined?undefined:JSON.stringify(contents);
    const headers={authorization:target.authorization,...(body===undefined?{}:{
      'content-type':'application/json','content-length':String(Buffer.byteLength(body)),
    })};
    const call=request({host:'127.0.0.1',port:target.port,agent:false,path,
      method:post?'POST':'GET',headers},response=>{
      const status=response.statusCode??0;
      if(status!==200&&status!==201){response.destroy();done({status});return;}
      let size=0;const chunks:Buffer[]=[];
      response.on('error',()=>done());
      response.on('data',(chunk:Buffer)=>{
        size+=chunk.length;
        if(size>4096){response.destroy();done();return;}
        chunks.push(chunk);
      });
      response.on('end',()=>{
        try{
          const value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
          if(!value||typeof value!=='object'||Array.isArray(value)){done();return;}
          done({status,body:value});
        }catch{done();}
      });
    });
    timer=setTimeout(()=>{call.destroy();done();},1000);
    call.on('error',()=>done());
    call.end(body);
  });
}

/** A fixed local task bridge; clients cannot supply arbitrary hosts, methods, or paths. */
export function daemonRuntimeStatus(port:string|undefined,token:string){
  if(port===undefined)return undefined;
  const target=runtimeTarget(port,token);
  return async(id:string,operation:LocalTaskOperation='status',text?:string):Promise<LocalTaskStatus|undefined>=>{
    if(!localTaskId(id)||!(['status','cancel','submit'] as const).includes(operation)||
      (operation==='submit'?!localTaskPrompt(text):text!==undefined))return undefined;
    const cancel=operation==='cancel',submit=operation==='submit';
    const path=submit?'/v1/runtime/tasks':'/v1/runtime/tasks/'+id+(cancel?'/cancel?view=status':'/status');
    const result=await localRequest(target,path,submit?{messageId:id,text}:undefined,submit||cancel);
    if(result?.status!==200&&(!submit||result?.status!==201))return undefined;
    return readLocalTaskStatus(result.body?.task,submit?undefined:id);
  };
}

/** Approval is available only to the configured device relay, not the generic IPC protocol. */
export function daemonRuntimeLaunch(port:string,token:string){
  const target=runtimeTarget(port,token);
  return async(id:string,grant:LocalLaunchGrant):Promise<'accepted'|'refused'|undefined>=>{
    if(!localTaskId(id)||!localLaunchGrant(grant))return 'refused';
    const result=await localRequest(target,'/v1/runtime/tasks/'+id+'/approval?view=launch-receipt',
      {approvalId:grant.approvalId,actionDigest:grant.actionDigest,decision:'approve'});
    if(result?.status===404||result?.status===409)return 'refused';
    if(result?.status!==200)return undefined;
    const task=result.body?.task;
    const status=readLocalTaskStatus(task,id);
    if(!status||!task||typeof task!=='object'||!('approval' in task)||!task.approval||typeof task.approval!=='object')
      return undefined;
    const approval=task.approval as Record<string,unknown>;
    if(approval.id!==grant.approvalId||approval.actionDigest!==grant.actionDigest||approval.state!=='approved')
      return undefined;
    return status.cancellationRequested||status.state==='cancelled'?'refused':'accepted';
  };
}

/** Test exact local launch bindings without resolving prompts or consuming approvals. */
export function daemonRuntimePreflight(port:string,token:string){
  const target=runtimeTarget(port,token);
  return async(bindings:readonly (LocalLaunchGrant&{taskId:string})[]):Promise<string[]>=>{
    if(!Array.isArray(bindings)||bindings.length>32||bindings.some(binding=>!localTaskId(binding.taskId)||
      !localLaunchGrant({approvalId:binding.approvalId,actionDigest:binding.actionDigest})))return [];
    const requested=new Set(bindings.map(binding=>binding.taskId));
    if(requested.size!==bindings.length)return [];
    const safe=bindings.map(({taskId,approvalId,actionDigest})=>({taskId,approvalId,actionDigest}));
    const result=await localRequest(target,'/v1/runtime/tasks/device-preflight',{bindings:safe});
    const ready=result?.body?.readyTaskIds;
    if(result?.status!==200||!Array.isArray(ready)||ready.length>requested.size||new Set(ready).size!==ready.length||
      !ready.every(id=>typeof id==='string'&&requested.has(id)))return [];
    return ready as string[];
  };
}
