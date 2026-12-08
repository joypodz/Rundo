import {isAbsolute,normalize,parse} from 'node:path';
import type {JsonLineRpc} from './json-line-rpc.ts';
import {permittedAcpModelChoice,type AcpModelChoice} from './acp-v2-choice.ts';
import {projectAcpV2ModelOptions,unavailableAcpModelOptions,type AcpModelOptions} from './acp-v2-options.ts';

const record=(value:unknown):value is Record<string,unknown>=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const failure=()=>new Error('ACP v2 预览拒绝当前操作');
const wireId=(id:unknown):id is string=>typeof id==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,127}$/.test(id);
const stopReasons=new Set(['end_turn','max_tokens','max_turn_requests','refusal','cancelled','error']);
const states=['idle','running','requires_action','unknown'] as const;
type Foreground=typeof states[number];
type Request={method:string;params:Record<string,unknown>};
type ChoiceTicket=Readonly<{request:Request;revision:number;choice:AcpModelChoice}>;
type FeatureFlags=Readonly<{version:2;sessions:boolean;authenticationAdvertised:boolean}>;

export async function inspectAcpV2Preview(rpc:JsonLineRpc):Promise<FeatureFlags>{
  try{
    const value=await rpc.invoke('initialize',{
      protocolVersion:2,capabilities:{},info:{name:'rundo',title:'Rundo',version:'0.1.0'},
    });
    if(!record(value)||value.protocolVersion!==2||!record(value.capabilities)||!record(value.info)||
      typeof value.info.name!=='string'||!value.info.name||typeof value.info.version!=='string'||!value.info.version||
      (value.authMethods!==undefined&&(!Array.isArray(value.authMethods)||value.authMethods.length>16)))throw failure();
    return {version:2,sessions:record(value.capabilities.session),authenticationAdvertised:
      Array.isArray(value.authMethods)&&value.authMethods.length>0};
  }catch(error){rpc.close();throw error;}
}

/** Inert wire contract for one isolated fixture session. An ACP configuration or
 * working directory is not OS isolation. No commands or external Agent are started. */
export class AcpV2PreviewSession {
  private readonly cwd:string;
  private phase:'ready'|'opening'|'open'|'pending'|'accepted'='ready';
  private sessionId:string|undefined;
  private modelOptions=unavailableAcpModelOptions();
  private modelRevision=0;
  private messageId:string|undefined;
  private action:Foreground='idle';
  private stop:string|undefined;
  private cancellationRequested=false;
  private unansweredAtDisconnect=false;
  private resume:'none'|'waiting'|'observed'|'failed'='none';

  constructor(cwd:string,features:FeatureFlags){
    if(features.version!==2||!features.sessions||features.authenticationAdvertised||!isAbsolute(cwd)||
      normalize(cwd)!==cwd||parse(cwd).root===cwd||/[\x00-\x1f]/.test(cwd))throw failure();
    this.cwd=cwd;
  }
  requestSession():Request{
    if(this.phase!=='ready')throw failure();
    this.phase='opening';
    return {method:'session/new',params:{cwd:this.cwd,mcpServers:[]}};
  }
  acceptSession(value:unknown){
    if(this.phase!=='opening'||!record(value)||!wireId(value.sessionId))throw failure();
    this.sessionId=value.sessionId;this.phase='open';
    this.replaceModelOptions(projectAcpV2ModelOptions(value.configOptions,true));
  }
  requestPrompt(key:string,text:string):Request{
    if(this.resume!=='none'||this.phase!=='open'||this.action!=='idle'||!this.sessionId||!wireId(key)||
      typeof text!=='string'||!text.trim()||Buffer.byteLength(text)>12_000)throw failure();
    // A keyed prompt can deduplicate insertion only while the provider retains
    // the key. This preview does not automatically resend after ambiguous loss.
    this.phase='pending';
    this.stop=undefined;
    return {method:'session/prompt',params:{sessionId:this.sessionId,idempotencyKey:key,prompt:[{type:'text',text}]}};
  }
  acceptPrompt(value:unknown){
    if(this.resume!=='none'||this.unansweredAtDisconnect||this.phase!=='pending'||!record(value)||!wireId(value.messageId))throw failure();
    this.messageId=value.messageId;this.phase='accepted';
  }
  observe(method:string,params:unknown){
    if(method!=='session/update'||!this.sessionId||!record(params)||params.sessionId!==this.sessionId||
      !record(params.update)||this.resume==='failed')return false;
    const update=params.update;
    if(update.sessionUpdate==='config_option_update'){
      if(this.resume!=='none')return false; // The setup reply supplies the replacement list.
      this.replaceModelOptions(projectAcpV2ModelOptions(update.configOptions,false));
      return true;
    }
    if(update.sessionUpdate!=='state_update')return false;
    const next=states.find(item=>item===update.state);
    if(!next)return false;
    this.action=next;
    if(this.resume!=='none'){
      this.resume='observed';
      // A resumed idle stop reason is historical context, never a new completion.
      return true;
    }
    // Idle describes the aggregate session, not completion of a particular
    // prompt. Project only a recognized reason; don't infer one from silence.
    this.stop=next==='idle'&&typeof update.stopReason==='string'&&stopReasons.has(update.stopReason)?update.stopReason:undefined;
    return true;
  }
  requestResume(features:FeatureFlags):Request{
    if(!this.sessionId||!['none','failed'].includes(this.resume)||features.version!==2||!features.sessions||features.authenticationAdvertised)
      throw failure();
    if(this.phase==='pending')this.unansweredAtDisconnect=true;
    this.resume='waiting';this.action='unknown';this.stop=undefined;
    this.replaceModelOptions(unavailableAcpModelOptions());
    // Restore the original session only. Never grant tools or replay prompts/history.
    return {method:'session/resume',params:{sessionId:this.sessionId,cwd:this.cwd,mcpServers:[]}};
  }
  acceptResume(value:unknown){
    if(this.resume!=='observed'||!record(value)||
      (value.sessionId!==undefined&&value.sessionId!==this.sessionId))throw failure();
    this.replaceModelOptions(projectAcpV2ModelOptions(value.configOptions,true));
    this.resume='none';
    // Resume does not show whether an unanswered prompt was inserted or its key survived.
    // The original pending/accepted phase and message ID are left unchanged.
  }
  failResume(){
    if(this.resume==='none')throw failure();
    this.resume='failed';this.action='unknown';this.stop=undefined;
    this.replaceModelOptions(unavailableAcpModelOptions());
  }
  requestCancel():Request{
    if(this.resume!=='none'||!this.sessionId||!['pending','accepted'].includes(this.phase)||
      (this.action!=='running'&&this.action!=='requires_action')||this.cancellationRequested)throw failure();
    this.cancellationRequested=true;
    return {method:'session/cancel',params:{sessionId:this.sessionId}};
  }
  private replaceModelOptions(options:AcpModelOptions){
    this.modelOptions=options;this.modelRevision++;
  }
  modelCatalogRevision(){return this.modelRevision;}
  requestModelChoice(choice:AcpModelChoice):ChoiceTicket{
    const selected=permittedAcpModelChoice(this.modelOptions,choice);
    if(!selected||selected.currentValue===choice.value||!this.sessionId||this.resume!=='none'||this.phase!=='accepted')
      throw failure();
    return {revision:this.modelRevision,choice:{...choice},request:{method:'session/set_config_option',params:{
      sessionId:this.sessionId,configId:choice.configId,type:'id',value:choice.value,
    }}};
  }
  acceptModelChoice(ticket:ChoiceTicket,value:unknown){
    // A full replacement notification may have arrived before this reply.
    if(this.modelRevision!==ticket.revision)return 'superseded';
    if(!record(value)||(value.sessionId!==undefined&&value.sessionId!==this.sessionId)){
      this.loseModelChoice(ticket);return 'unknown';
    }
    const next=projectAcpV2ModelOptions(value.configOptions,false);
    if(permittedAcpModelChoice(next,ticket.choice)?.currentValue!==ticket.choice.value){
      this.loseModelChoice(ticket);return 'unknown';
    }
    this.replaceModelOptions(next);
    return 'confirmed';
  }
  loseModelChoice(ticket:ChoiceTicket){
    if(this.modelRevision===ticket.revision)this.replaceModelOptions(unavailableAcpModelOptions());
  }
  modelCatalog(){return structuredClone(this.modelOptions);}
  snapshot(){
    return {phase:this.phase,sessionId:this.sessionId,messageId:this.messageId,foreground:this.action,
      sessionStopReason:this.stop,cancellationRequested:this.cancellationRequested};
  }
}
