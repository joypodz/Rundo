import {randomUUID} from 'node:crypto';
import type {RemoteStatus} from '../../../packages/protocol/src/index.ts';
import type {AcpModelChoice} from '../../../packages/agent-drivers/src/acp-v2-choice.ts';
import {AcpV2PreviewSession,inspectAcpV2Preview} from '../../../packages/agent-drivers/src/acp-v2-preview.ts';
import type {Driver,DriverCapabilities,StartRequest} from '../../../packages/agent-drivers/src/index.ts';
import type {JsonLineRpc} from '../../../packages/agent-drivers/src/json-line-rpc.ts';

type Wire={kind:'synthetic-acp-wire';rpc:JsonLineRpc;connected():boolean};
type Entry={handle:string;id:string;epoch:number;busy:boolean;accepted:boolean;
  session?:AcpV2PreviewSession;wire?:Wire;cancel:'new'|'sent'|'unknown';
  choiceFence?:{id:string;epoch:number;revision:number}};
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const unknown=()=>Error('模拟 ACP 尚未得到可归属的确认');

/** Synthetic-only bridge. It cannot launch an Agent or turn session-idle into a task result. */
export class AcpMockDriver implements Driver{
  readonly capabilities:DriverCapabilities=Object.freeze({protocolVersion:1,execution:'local',recoveryLookup:true,cancellation:true});
  private readonly entries=new Map<string,Entry>();
  private readonly handles=new Map<string,Entry>();
  private readonly cwd:string;
  private readonly connect:(observe:(method:string,params:unknown)=>void)=>Wire;
  private closed=false;
  private readonly choiceEnabled:boolean;
  constructor(cwd:string,connect:(observe:(method:string,params:unknown)=>void)=>Wire,options:{allowSyntheticModelChoice?:boolean}={}){
    this.cwd=cwd;this.connect=connect;this.choiceEnabled=options.allowSyntheticModelChoice===true;
  }
  private drop(entry:Entry){
    const previous=entry.wire;
    entry.epoch++;entry.wire=undefined;entry.choiceFence=undefined;previous?.rpc.close();
  }
  private async connectEntry(entry:Entry){
    if(this.closed)throw unknown();
    this.drop(entry);
    const epoch=entry.epoch;
    const wire=this.connect((method,params)=>{
      if(!this.closed&&entry.epoch===epoch)entry.session?.observe(method,params);
    });
    if(wire.kind!=='synthetic-acp-wire')throw unknown();
    entry.wire=wire;
    const flags=await inspectAcpV2Preview(wire.rpc);
    if(this.closed||!wire.connected()||!flags.sessions||flags.authenticationAdvertised)throw unknown();
    return {wire,flags};
  }
  async start(input:StartRequest){
    if(this.closed||!uuid.test(input.runId)||input.idempotencyKey!==input.runId+':start'||
      this.entries.has(input.idempotencyKey)||this.entries.size>=64)throw unknown();
    const entry:Entry={handle:randomUUID(),id:input.runId,epoch:0,busy:true,accepted:false,cancel:'new'};
    this.entries.set(input.idempotencyKey,entry);
    try{
      const {wire,flags}=await this.connectEntry(entry);
      const session=new AcpV2PreviewSession(this.cwd,flags);entry.session=session;
      const open=session.requestSession();
      await wire.rpc.invoke(open.method,open.params,500,value=>session.acceptSession(value));
      if(this.closed||!wire.connected())throw unknown();
      const prompt=session.requestPrompt(input.idempotencyKey,input.prompt);
      const reply=await wire.rpc.invoke(prompt.method,prompt.params,500);
      if(this.closed||!wire.connected())throw unknown();
      session.acceptPrompt(reply);
      entry.accepted=true;this.handles.set(entry.handle,entry);
      return {externalId:entry.handle};
    }catch{
      this.drop(entry);throw unknown();
    }finally{entry.busy=false;}
  }
  async lookup(key:string){
    const entry=this.entries.get(key);
    return !this.closed&&entry?.accepted?{externalId:entry.handle}:undefined;
  }
  private async resume(entry:Entry){
    const session=entry.session;
    if(!session||!entry.accepted)throw unknown();
    if(entry.wire?.connected())return {session,wire:entry.wire};
    let requested=false;
    try{
      const {wire,flags}=await this.connectEntry(entry);
      const request=session.requestResume(flags);requested=true;
      await wire.rpc.invoke(request.method,request.params,500,value=>session.acceptResume(value));
      if(this.closed||!wire.connected())throw unknown();
      return {session,wire};
    }catch{
      if(requested)session.failResume();
      this.drop(entry);throw unknown();
    }
  }
  /** The synthetic transport's current options only; never starts or resumes a session to preview them. */
  getSessionModelOptions(handle:string){
    const entry=this.handles.get(handle);
    return !this.closed&&entry?.accepted&&!entry.busy&&entry.wire?.connected()&&entry.wire.rpc.isOpen()?entry.session?.modelCatalog():undefined;
  }
  allowsSyntheticModelChoice(){return this.choiceEnabled;}
  getSyntheticModelChoiceCatalog(handle:string){
    const entry=this.handles.get(handle);
    const catalog=this.getSessionModelOptions(handle);
    if(!this.choiceEnabled||!entry?.session||catalog?.status!=='available'||entry.cancel!=='new')return undefined;
    const revision=entry.session.modelCatalogRevision();
    if(entry.choiceFence?.epoch!==entry.epoch||entry.choiceFence.revision!==revision)
      entry.choiceFence={id:randomUUID(),epoch:entry.epoch,revision};
    return {fence:entry.choiceFence.id,catalog};
  }
  async chooseSyntheticSessionModel(handle:string,fence:string,choice:AcpModelChoice){
    const entry=this.handles.get(handle);
    if(!this.choiceEnabled||this.closed||!entry?.session||!entry.wire||!entry.accepted||entry.busy||
      entry.cancel!=='new'||!entry.wire.connected()||!entry.wire.rpc.isOpen()||entry.choiceFence?.id!==fence||
      entry.choiceFence.epoch!==entry.epoch||entry.choiceFence.revision!==entry.session.modelCatalogRevision())throw unknown();
    const {session,wire,epoch}=entry;
    const ticket=session.requestModelChoice(choice);
    entry.busy=true;entry.choiceFence=undefined;
    let settled:{status:'confirmed'|'superseded'|'unknown'}|undefined;
    try{
      await wire.rpc.invoke(ticket.request.method,ticket.request.params,500,value=>{
        if(!this.closed&&entry.epoch===epoch&&entry.wire===wire&&wire.connected())
          settled={status:session.acceptModelChoice(ticket,value)};
      });
      if(this.closed||entry.epoch!==epoch||entry.wire!==wire||!wire.connected()||!settled)throw unknown();
      if(settled.status==='confirmed'&&session.modelCatalogRevision()!==ticket.revision+1)
        return {status:'superseded' as const};
      return settled;
    }catch{
      if(entry.epoch===epoch&&entry.wire===wire)session.loseModelChoice(ticket);
      return {status:'unknown' as const};
    }finally{entry.busy=false;}
  }
  async getStatus(handle:string):Promise<RemoteStatus>{
    const entry=this.handles.get(handle);
    if(this.closed||!entry||entry.busy)throw unknown();
    entry.busy=true;
    try{
      const {session}=await this.resume(entry);
      if(this.closed)throw unknown();
      const {foreground}=session.snapshot();
      // ACP's fixture state updates are session-level, not a result tied to the accepted message.
      // Even a recognized idle stop reason must stay unknown for this task.
      if(foreground==='running'||foreground==='requires_action')return {state:'running'};
      throw unknown();
    }catch{throw unknown();}
    finally{entry.busy=false;}
  }
  async requestCancel(handle:string,key:string){
    const entry=this.handles.get(handle);
    if(this.closed||!entry||entry.busy||key!==entry.id+':cancel'||entry.cancel==='unknown')throw unknown();
    if(entry.cancel==='sent')return;
    entry.busy=true;
    try{
      const {session,wire}=await this.resume(entry);
      const request=session.requestCancel();
      entry.cancel='unknown'; // No retry of a transport submission whose result may be lost.
      await wire.rpc.notify(request.method,request.params);
      if(this.closed||!wire.connected())throw unknown();
      entry.cancel='sent';
    }catch{throw unknown();}
    finally{entry.busy=false;}
  }
  close(){
    this.closed=true;
    for(const entry of this.entries.values())this.drop(entry);
    this.entries.clear();this.handles.clear();
  }
}
