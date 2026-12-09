import {timingSafeEqual} from 'node:crypto';
import {localTaskId,localTaskPrompt,readLocalTaskStatus,type LocalTaskStatus,type LocalTaskOperation} from './runtime-bridge.ts';

export const validToken=(token:string)=>typeof token==='string'&&/^[a-f0-9]{64}$/.test(token);
export const frameLimit=32_000;
type Frame={op:'ping'}|{op:'task-status'|'task-cancel';id:string}|{op:'task-submit';id:string;text:string};
export function daemonFrame(body:Uint8Array,expected:Uint8Array):Frame|undefined{
  if(body.length>frameLimit||expected.length!==64)return undefined;
  try{
    const line=new TextDecoder('utf-8',{fatal:true}).decode(body);
    if(!line.endsWith('\n')||line.indexOf('\n')!==line.length-1)return undefined;
    const request=JSON.parse(line);
    if(!request||Array.isArray(request)||typeof request!=='object'||!validToken(request.token)||
      !timingSafeEqual(expected,Buffer.from(request.token,'ascii')))return;
    const count=Object.keys(request).length;
    if(count===2&&body.length<=1024&&request.op==='ping')return {op:'ping'};
    if(count===3&&(request.op==='task-status'||request.op==='task-cancel')&&localTaskId(request.id))return {op:request.op,id:request.id};
    if(count===4&&request.op==='task-submit'&&localTaskId(request.id)&&localTaskPrompt(request.text))return {op:'task-submit',id:request.id,text:request.text};
  }catch{return undefined;}
}
export function isDaemonHealthFrame(body:Uint8Array,expected:Uint8Array){
  return daemonFrame(body,expected)?.op==='ping';
}
export type DaemonBinding=Readonly<{directory:string;token:string;taskStatus?:(id:string,operation:LocalTaskOperation,text?:string)=>Promise<LocalTaskStatus|undefined>}>;

export const unavailableDaemon=()=>Error('本机 Daemon 不可用或未授权');
export type DaemonTransport='unix'|'windows-pipe';

export function requestFrame(binding:DaemonBinding,id?:string,operation:LocalTaskOperation='status',text?:string){
  const payload=id===undefined?{op:'ping',token:binding.token}:{op:operation==='submit'?'task-submit':operation==='cancel'?'task-cancel':'task-status',id,token:binding.token,
    ...(operation==='submit'?{text}:{})};
  return JSON.stringify(payload)+'\n';
}

export function readDaemonResponse(body:Uint8Array,transport:DaemonTransport,id?:string,operation:LocalTaskOperation='status'){
  try{
    if(body.length>1024)throw unavailableDaemon();
    const value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(body));
    if(!value||typeof value!=='object'||Object.keys(value).length!==2||value.ok!==true)throw unavailableDaemon();
    if(id===undefined){if(value.transport!==transport)throw unavailableDaemon();return;}
    const task=readLocalTaskStatus(value.task,operation==='submit'?undefined:id);
    if(!task)throw unavailableDaemon();
    return task;
  }catch{throw unavailableDaemon();}
}

export async function replyToDaemonFrame(body:Uint8Array,expected:Uint8Array,binding:DaemonBinding,transport:DaemonTransport){
  const denied='{"ok":false}\n';
  const frame=daemonFrame(body,expected);
  if(frame?.op==='ping')return JSON.stringify({ok:true,transport})+'\n';
  if(!frame||!binding.taskStatus)return denied;
  // Invalid or unauthenticated frames never reach the application bridge.
  try{
    const task=await binding.taskStatus(frame.id,frame.op==='task-submit'?'submit':frame.op==='task-cancel'?'cancel':'status',
      frame.op==='task-submit'?frame.text:undefined);
    return task?JSON.stringify({ok:true,task})+'\n':denied;
  }catch{return denied;}
}
