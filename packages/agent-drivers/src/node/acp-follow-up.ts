import {matchAcpEcho} from './acp-echo.ts';
import {createHash} from 'node:crypto';
import {AcpV2FollowUpGate} from '@rundo/core';
import {methods} from '@agentclientprotocol/sdk/experimental/v2';
import type {ClientContext} from '@agentclientprotocol/sdk/experimental/v2/unstable';
import {allowsAcpSession,prepareAcpEcho,withLocalAcpV2,type LocalAgent} from './acp-stdio.ts';
import {workspaceSafetyFuse,type WorkspaceGrant} from './safety-fuse.ts';
import type {Authorization} from './acp-session.ts';

type Prompt=Readonly<{key:string;text:string}>;
type FollowUp=Prompt&Readonly<{mode:'steer'|'queue'}>;
type Output=Readonly<{messageId:string;text:string;promptKey:string}>;
const id=(value:string)=>typeof value==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9:._-]{0,127}$/.test(value);
const deny=()=>Error('ACP 后续提示未获得可归属的确认');

type Session=Awaited<ReturnType<ReturnType<ClientContext['buildSession']>['start']>>;
function validatePrompt(entry:Prompt){
  return id(entry.key)&&typeof entry.text==='string'&&Boolean(entry.text.trim())&&Buffer.byteLength(entry.text)<=12_000;
}

/** One pre-approved follow-up on the original exclusive SDK session. No external router is wired here. */
export async function runApprovedAcpFollowUp(
  agent:LocalAgent,grant:WorkspaceGrant,taskId:string,first:Prompt,next:FollowUp,
  authorize:Authorization,output:(value:Output)=>void,signal?:AbortSignal,
){
  const {owner,workspace,root}=grant;
  const original=Object.freeze({key:first.key,text:first.text});
  const later=Object.freeze({key:next.key,text:next.text,mode:next.mode});
  if(agent.cwd!==root||!id(taskId)||!validatePrompt(original)||!validatePrompt(later)||
    original.key===later.key||!['steer','queue'].includes(later.mode))throw deny();
  // Each approval covers the exact prompt text and its owner, workspace, and task.
  const approved=(prompt:Prompt)=>!signal?.aborted&&authorize(Object.freeze({
    owner,workspace,taskId,key:prompt.key,digest:createHash('sha256').update(prompt.text).digest('hex'),
  }))===true;
  const verifyAll=()=>approved(original)&&approved(later);
  // Validate both before launch. Authority is checked again before cancellation or prompt insertion.
  const guard=await workspaceSafetyFuse({owner,workspace,root},verifyAll);
  await guard.assertRoot();
  return withLocalAcpV2(agent,45_000,signal,async(ctx,init,stop,admission,observeAuth)=>{
    if(!await allowsAcpSession(ctx,init,admission,observeAuth))throw deny();
    const options={cancellationSignal:stop,stopWaitingOnCancel:true};
    await guard.assertRoot();
    const session=await ctx.buildSession({cwd:root,additionalDirectories:[],mcpServers:[]}).start(options);
    const scope={sessionId:session.sessionId,epoch:1};
    let sequence=0,codex=false;
    let gate:AcpV2FollowUpGate|undefined;
    const run=async(session:Session,entry:Prompt,cancel:boolean,priorMessageId?:string)=>{
      await guard.assertRoot();
      const receipt=await session.prompt(entry.text,{...options,idempotencyKey:entry.key});
      if(!id(receipt.messageId)||receipt.messageId===priorMessageId||!verifyAll())throw deny();
      if(!gate){
        gate=new AcpV2FollowUpGate(scope,{messageId:receipt.messageId,seq:sequence},true);
        if(gate.offer({key:later.key,text:later.text,mode:later.mode})!=='queued')throw deny();
      }else if(!gate.inserted({...scope,messageId:receipt.messageId,seq:++sequence,receiptKey:entry.key}))throw deny();
      const decision=gate;
      // Wait for this prompt's receipt and running state before accepting an idle update.
      const echo=matchAcpEcho(receipt.messageId,entry.text,codex);
      let running=false,notified=false;
      let bytes=0;
      for(let i=0;i<256;i++){
        const {notification,update:incoming}=await session.nextUpdate(stop);
        if(!verifyAll()||notification.sessionId!==session.sessionId)throw deny();
        const update=echo(incoming,running);
        if(!update)continue;
        if(update.sessionUpdate==='state_update'){
          if(update.state==='running'){
            running=true;
            decision.observe({...scope,seq:++sequence,foreground:'running'});
            if(cancel&&!notified){
              const effect=decision.take();
              if(effect?.kind!=='cancel')throw deny();
              await guard.assertRoot();
              notified=true;
              await ctx.notify(methods.agent.session.cancel,{sessionId:effect.sessionId});
            }
          }else if(running&&update.state==='idle'){
            const expected=cancel?'cancelled':'end_turn';
            if(update.stopReason!==expected||!Array.isArray(update.background)||update.background.length!==0||
              (cancel&&!notified))throw deny();
            decision.observe({...scope,seq:++sequence,foreground:'idle',stopReason:expected});
            if(decision.status.phase!=='settled')throw deny();
            return receipt.messageId;
          }else if(running&&update.state==='unknown')throw deny();
        }else if(running&&update.sessionUpdate==='agent_message_chunk'){
          const block=update.content;
          if(!block||typeof block!=='object'||!('type' in block)||block.type!=='text')continue;
          const text='text' in block?block.text:undefined;
          if(typeof text!=='string'||typeof update.messageId!=='string'||!id(update.messageId))throw deny();
          bytes+=Buffer.byteLength(text);
          if(bytes>32_000)throw deny();
          output({messageId:update.messageId,text,promptKey:entry.key});
        }
      }
      throw deny();
    };
    try{
      codex=await prepareAcpEcho(agent,ctx,init,session.sessionId,admission);
      const previous=await run(session,original,later.mode==='steer');
      const effect=gate?.take();
      if(effect?.kind!=='next-prompt'||effect.items.length!==1||effect.receiptKey!==later.key)throw deny();
      const item=effect.items[0];
      if(!item||item.text!==later.text)throw deny();
      await run(session,{key:effect.receiptKey,text:item.text},false,previous);
      return {foregroundEnded:true as const,followUpMode:later.mode};
    }finally{session.dispose();}
  },undefined,verifyAll);
}
