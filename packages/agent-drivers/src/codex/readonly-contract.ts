import {isAbsolute,normalize,parse} from 'node:path';

const object=(v:unknown):v is Record<string,unknown>=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const id=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(v);
const failure=()=>new Error('Codex 只读试验契约拒绝当前操作');
const statuses={inProgress:'running',completed:'succeeded',failed:'failed',interrupted:'cancelled'} as const;
type State=typeof statuses[keyof typeof statuses];
const state=(v:unknown)=>typeof v==='string'&&Object.hasOwn(statuses,v)?statuses[v as keyof typeof statuses]:undefined;
type Request={method:string;params:Record<string,unknown>};

/** Pure wire contract. The caller supplies an independently authorized workspace
 * and isolated transport; this class neither opens a process nor sends a request. */
export class CodexReadOnlyRun {
  private readonly cwd:string;
  private phase:'fresh'|'opening'|'open'|'starting'|'attached'|'terminal'='fresh';
  private thread:string|undefined;
  private turn:string|undefined;
  private result:State|undefined;
  private early:{id:string;state:State}|undefined;
  private interruptIssued=false;
  private statusPending=false;

  constructor(approvedDirectory:string){
    if(!isAbsolute(approvedDirectory)||approvedDirectory===parse(approvedDirectory).root||
      normalize(approvedDirectory)!==approvedDirectory||/[\x00-\x1f]/.test(approvedDirectory))
      throw failure();
    this.cwd=approvedDirectory;
  }
  requestThread():Request{
    if(this.phase!=='fresh')throw failure();
    this.phase='opening';
    return {method:'thread/start',params:{cwd:this.cwd,ephemeral:true,approvalPolicy:'never',sandbox:'read-only'}};
  }
  acceptThread(value:unknown){
    if(this.phase!=='opening'||!object(value)||!object(value.thread)||!id(value.thread.id)||
      value.cwd!==this.cwd||value.thread.cwd!==this.cwd||value.thread.ephemeral!==true||value.thread.path!==null||
      value.approvalPolicy!=='never'||!object(value.sandbox)||
      value.sandbox.type!=='readOnly'||value.sandbox.networkAccess!==false)throw failure();
    this.thread=value.thread.id;
    this.phase='open';
  }
  requestTurn(messageId:string,prompt:string):Request{
    if(this.phase!=='open'||!this.thread||!id(messageId)||typeof prompt!=='string'||
      !prompt.trim()||Buffer.byteLength(prompt)>12_000)throw failure();
    // The protocol does not promise deduplication for clientUserMessageId.
    // Once constructed, a missing start reply remains ambiguous, not retryable.
    this.phase='starting';
    return {method:'turn/start',params:{threadId:this.thread,clientUserMessageId:messageId,
      approvalPolicy:'never',sandboxPolicy:{type:'readOnly',networkAccess:false},
      input:[{type:'text',text:prompt,text_elements:[]}]}};
  }
  acceptTurn(value:unknown){
    if(this.phase!=='starting'||!object(value)||!object(value.turn)||!id(value.turn.id))throw failure();
    const result=state(value.turn.status);
    if(!result)throw failure();
    if(this.early&&this.early.id===value.turn.id&&result!=='running'&&result!==this.early.state)throw failure();
    this.turn=value.turn.id;
    this.result=this.early?.id===this.turn?this.early.state:result;
    this.early=undefined;
    this.phase=this.result==='running'?'attached':'terminal';
  }
  observeCompleted(params:unknown){
    if(!object(params)||params.threadId!==this.thread||!this.thread||!object(params.turn)||!id(params.turn.id))return false;
    const result=state(params.turn.status);
    if(!result||result==='running')return false;
    if(this.phase==='starting'){
      // A small terminal notification may precede its start acknowledgement.
      // Quarantine just one candidate and require its exact acknowledged turn ID.
      if(!this.early)this.early={id:params.turn.id,state:result};
      return false;
    }
    if(this.phase!=='attached'||params.turn.id!==this.turn)return false;
    this.result=result;this.phase='terminal';
    return true;
  }
  requestStatus():Request{
    if(this.phase!=='attached'||!this.thread||!this.turn||this.statusPending)throw failure();
    this.statusPending=true;
    // Read the active thread only. An ephemeral thread may no longer exist; an
    // unavailable read must never be interpreted as permission to create a turn.
    return {method:'thread/turns/list',params:{threadId:this.thread,limit:3,sortDirection:'desc',itemsView:'notLoaded'}};
  }
  acceptStatus(value:unknown){
    if(!this.statusPending)throw failure();
    this.statusPending=false;
    if(!object(value)||!Array.isArray(value.data)||value.data.length>3)throw failure();
    const rows=value.data.filter(row=>object(row)&&row.id===this.turn);
    if(rows.length!==1)return undefined;
    const observed=state(rows[0].status);
    if(!observed)throw failure();
    if(this.phase==='terminal')return this.result;
    if(this.phase!=='attached')throw failure();
    if(observed!=='running'){this.result=observed;this.phase='terminal';}
    return this.result;
  }
  failStatus(){
    if(!this.statusPending)throw failure();
    this.statusPending=false;
  }
  requestInterrupt():Request{
    if(this.phase!=='attached'||!this.thread||!this.turn||this.interruptIssued)throw failure();
    this.interruptIssued=true;
    return {method:'turn/interrupt',params:{threadId:this.thread,turnId:this.turn}};
  }
  snapshot(){
    // Interrupt is an intent, not a terminal response; never include provider text.
    return {phase:this.phase,threadId:this.thread,turnId:this.turn,state:this.result,interruptRequested:this.interruptIssued};
  }
}
