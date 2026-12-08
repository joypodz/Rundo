const utf8Size=(text:string)=>new TextEncoder().encode(text).byteLength;
const validKey=(value:unknown):value is string=>typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,127}$/.test(value);
const maxPending=8,maxSeen=128,maxItemBytes=3000,maxBatchBytes=10_000;
const validSeq=(seq:number)=>Number.isSafeInteger(seq)&&seq>=0;
type Scope=Readonly<{sessionId:string;epoch:number}>;
type Update=Scope&Readonly<{seq:number;foreground:'idle'|'running'|'requires_action'|'unknown';stopReason?:string}>;
type Item=Readonly<{key:string;mode:'steer'|'queue';text:string}>;
type Phase='awaiting-running'|'running'|'cancel-requested'|'settled'|'waiting-insertion'|'review';
type Effect={kind:'cancel';sessionId:string;epoch:number}|{kind:'next-prompt';sessionId:string;epoch:number;receiptKey:string;items:Item[]};

/**
 * Pure decision gate. The caller must own the sole input writer for the
 * session and supply monotonic observations from that connection. Aggregate idle
 * is not enough if another writer or reconnect can make attribution ambiguous.
 * Effects are one-shot intentions, not dispatches. No process, wire, or filesystem access.
 */
export class AcpV2FollowUpGate {
  readonly #scope:Scope;
  #seq:number;
  #phase:Phase='awaiting-running';
  #cancelKey:string|undefined;
  #awaitingReceipt:string|undefined;
  #lastMessageId:string;
  readonly #seen=new Map<string,Item>();
  #pending:Item[]=[];

  constructor(scope:Scope,insertion:Readonly<{messageId:string;seq:number}>,exclusiveWriter:boolean){
    if(exclusiveWriter!==true||!validKey(scope.sessionId)||!validSeq(scope.epoch)||scope.epoch===0||
      !validKey(insertion.messageId)||!validSeq(insertion.seq))throw Error('ACP follow-up scope');
    this.#scope={sessionId:scope.sessionId,epoch:scope.epoch};
    this.#seq=insertion.seq;
    this.#lastMessageId=insertion.messageId;
  }

  offer(item:Item):'queued'|'duplicate'|'conflict'|'invalid'|'full'|'review'{
    if(!validKey(item.key)||!['steer','queue'].includes(item.mode)||typeof item.text!=='string'||!item.text.trim()||
      utf8Size(item.text)>maxItemBytes)return 'invalid';
    const previous=this.#seen.get(item.key);
    if(previous)return previous.mode===item.mode&&previous.text===item.text?'duplicate':'conflict';
    if(this.#phase==='review')return 'review';
    if(this.#pending.length>=maxPending||this.#seen.size>=maxSeen)return 'full';
    const entry={key:item.key,mode:item.mode,text:item.text};
    this.#seen.set(item.key,entry);this.#pending.push(entry);
    return 'queued';
  }

  #matches(scope:Scope){return scope.sessionId===this.#scope.sessionId&&scope.epoch===this.#scope.epoch;}

  observe(update:Update):boolean{
    if(!this.#matches(update)||!validSeq(update.seq)||update.seq<=this.#seq||this.#phase==='review')return false;
    this.#seq=update.seq;
    if(update.foreground==='unknown'){this.#phase='review';return true;}
    if(this.#phase==='waiting-insertion'){
      // A fast provider may report activity before replying to the new prompt.
      // Lose liveness rather than attribute that activity to the wrong turn.
      if(update.foreground!=='idle')this.#phase='review';
      return true;
    }
    if(this.#phase==='settled'){
      if(update.foreground!=='idle')this.#phase='review';
      return true;
    }
    if(update.foreground==='running'){
      if(this.#phase==='awaiting-running')this.#phase='running';
      return true;
    }
    if(update.foreground==='requires_action')return true; // Not proof a turn started.
    if(this.#phase==='awaiting-running')return true; // No active turn seen after acknowledged insertion.
    if(this.#phase==='cancel-requested'&&update.stopReason==='cancelled'){
      this.#phase='settled';return true;
    }
    if(this.#phase==='running'&&update.stopReason==='end_turn'){
      this.#phase='settled';return true;
    }
    this.#phase='review'; // Timeout, ambiguous completion, unexpected cancellation or provider error.
    return true;
  }

  take():Effect|undefined{
    const steer=this.#pending.find(item=>item.mode==='steer');
    if(this.#phase==='running'&&steer){
      this.#cancelKey=steer.key;this.#phase='cancel-requested';
      return {kind:'cancel',...this.#scope};
    }
    if(this.#phase!=='settled'||this.#pending.length===0)return;
    let items:Item[]=[];
    if(this.#cancelKey||steer){
      const item=this.#cancelKey?this.#pending.find(entry=>entry.key===this.#cancelKey):steer;
      if(!item){this.#phase='review';return;}
      items=[item];
    }else{
      let size=0;
      for(const item of this.#pending){
        const next=size+utf8Size(item.text)+(items.length?2:0);
        if(next>maxBatchBytes)break;
        items.push(item);size=next;
      }
    }
    const included=new Set(items.map(item=>item.key)),receiptKey=items[0]!.key;
    this.#pending=this.#pending.filter(item=>!included.has(item.key));
    this.#phase='waiting-insertion';this.#awaitingReceipt=receiptKey;this.#cancelKey=undefined;
    return {kind:'next-prompt',...this.#scope,receiptKey,items:items.map(item=>({...item}))};
  }

  inserted(ack:Scope&Readonly<{seq:number;receiptKey:string;messageId:string}>):boolean{
    if(!this.#matches(ack)||this.#phase!=='waiting-insertion'||!validSeq(ack.seq)||ack.seq<=this.#seq||
      ack.receiptKey!==this.#awaitingReceipt||!validKey(ack.messageId)||ack.messageId===this.#lastMessageId)return false;
    this.#seq=ack.seq;this.#lastMessageId=ack.messageId;
    this.#awaitingReceipt=undefined;this.#phase='awaiting-running';
    return true;
  }

  receiptLost(scope:Scope):boolean{
    if(!this.#matches(scope)||this.#phase==='review')return false;
    this.#phase='review';return true;
  }

  get status(){return {phase:this.#phase,pending:this.#pending.length,waitingForInsertion:this.#awaitingReceipt!==undefined};}
}
