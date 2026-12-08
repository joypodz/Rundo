import {createHash} from 'node:crypto';
import {methods,type McpServer} from '@agentclientprotocol/sdk/experimental/v2';
import {withLocalAcpV2,type LocalAgent} from './acp-stdio.ts';
import {workspaceSafetyFuse,type WorkspaceGrant} from './safety-fuse.ts';
import {readPermissionGate,type ReviewAcpReadPermission} from './read-permission.ts';

export type AcpSessionMcp=Readonly<{url:string;bearer:string}>;
export type AcpSessionMcpBinding=Readonly<{descriptor:AcpSessionMcp;close():void}>;
function mcpServers(binding:AcpSessionMcp|undefined):McpServer[]{
  if(!binding)return [];
  const match=/^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})\/v1\/runtime\/session-mcp$/.exec(binding.url);
  if(!match||Number(match[1])>65535||!/^rundo-session-[a-f0-9]{64}$/.test(binding.bearer))throw stopUnsafe();
  return [{type:'http',name:'Rundo Session',url:binding.url,headers:[{name:'Authorization',value:'Bearer '+binding.bearer}]}];
}

type Intent=Readonly<{taskId:string;key:string;prompt:string}>;
export type Admission=Readonly<{owner:string;workspace:string;taskId:string;key:string;digest:string}>;
export type Authorization=(admission:Admission)=>boolean;
const stopUnsafe=()=>Error('ACP 任务未获得可归属的执行许可');
const keyPattern=/^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/;
const streamLimit=32_000;

/** Runs an approved text turn; permission review is opt-in and never installs reverse tools. */
export async function runApprovedAcpTurn(
  agent:LocalAgent,grant:WorkspaceGrant,intent:Intent,authorize:Authorization,
  onText:(event:{text:string;messageId:string})=>void,signal?:AbortSignal,
  onInserted?:(messageId:string)=>void,
  onForeground?:(cancel:(()=>Promise<void>)|undefined)=>void,
  reviewRead?:ReviewAcpReadPermission,
  sessionMcp?:AcpSessionMcp,
){
  const {owner,workspace,root}=grant,{taskId,key,prompt}=intent;
  if(agent.cwd!==root||!keyPattern.test(taskId)||!keyPattern.test(key)||
    typeof prompt!=='string'||!prompt.trim()||Buffer.byteLength(prompt)>12_000)throw stopUnsafe();
  const admission=Object.freeze({owner,workspace,taskId,key,digest:createHash('sha256').update(prompt).digest('hex')});
  const active=()=>authorize(admission)===true&&!signal?.aborted;
  // Default direct runs advertise no MCP server and receive no session capability.
  const tools=mcpServers(sessionMcp);
  const guard=await workspaceSafetyFuse({owner,workspace,root},active);
  await guard.assertRoot();
  let scope:string|undefined,foregroundLive=false;
  const gate=reviewRead&&readPermissionGate({owner,workspace,taskId,guard,review:reviewRead,
    inScope:id=>active()&&foregroundLive&&id===scope});
  return withLocalAcpV2(agent,30_000,signal,async(ctx,init,stop)=>{
    // Authentication is a separate workflow; never try methods, credentials, or fallback here.
    if(!init.capabilities?.session||init.authMethods?.length)throw stopUnsafe();
    const options={cancellationSignal:stop,stopWaitingOnCancel:true};
    await guard.assertRoot();
    const session=await ctx.buildSession({cwd:root,additionalDirectories:[],mcpServers:tools}).start(options);
    scope=session.sessionId;
    try{
      await guard.assertRoot();
      const {messageId}=await session.prompt(prompt,{...options,idempotencyKey:key});
      if(!keyPattern.test(messageId)||!active())throw Error('ACP 提示确认无效');
      onInserted?.(messageId);
      // One real session, one approved writer. Do not infer completion from insertion or an old idle.
      let echoed=false,running=false,streamed=0;
      for(let i=0;i<256;i++){
        const {notification,update}=await session.nextUpdate(stop);
        if(!active()||notification.sessionId!==session.sessionId)throw stopUnsafe();
        if(update.sessionUpdate==='user_message'){
          if(update.messageId!==messageId||running)throw Error('ACP 提示归属无法确认');
          echoed=true;
        }else if(update.sessionUpdate==='state_update'&&echoed){
          if(update.state==='running'&&!running){
            running=true;foregroundLive=true;
            onForeground?.(async()=>{
              if(!foregroundLive||!active())throw stopUnsafe();
              stop.throwIfAborted();
              // ACP cancellation is a notification. Delivery alone is not a terminal result.
              await ctx.notify(methods.agent.session.cancel,{sessionId:session.sessionId});
            });
          }
          if(update.state==='idle'&&running){
            const reason=update.stopReason;
            const consistent=typeof reason==='string'&&['end_turn','refusal','cancelled','error','max_tokens','max_turn_requests'].includes(reason);
            // A foreground cancel does not stop listed background tools or subagents.
            const scopeKnown=reason!=='cancelled'||(Array.isArray(update.background)&&update.background.length===0);
            return {foregroundEnded:true as const,stopReason:consistent&&scopeKnown?reason:'unknown'};
          }
        }else if(update.sessionUpdate==='agent_message_chunk'&&echoed&&running){
          const block=update.content;
          if(!block||typeof block!=='object'||!('type' in block)||block.type!=='text')continue;
          const text='text' in block?block.text:undefined;
          if(typeof text!=='string'||typeof update.messageId!=='string'||!keyPattern.test(update.messageId))throw stopUnsafe();
          streamed+=Buffer.byteLength(text);
          if(streamed>streamLimit)throw Error('ACP 流超过限制');
          onText({text,messageId:update.messageId});
        }
      }
      throw Error('ACP 前台状态未确认');
    }finally{foregroundLive=false;onForeground?.(undefined);session.dispose();}
  },gate);
}
