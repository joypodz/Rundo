import {randomUUID} from 'node:crypto';
import type {RemoteStatus} from '../../../packages/protocol/src/index.ts';
import {CodexReadOnlyRun} from '../../../packages/agent-drivers/src/codex-readonly-contract.ts';
import type {Driver,DriverCapabilities,StartRequest} from '../../../packages/agent-drivers/src/index.ts';

type MockWire={
  kind:'synthetic-codex-wire';
  invoke(method:string,params:Record<string,unknown>):Promise<unknown>;
  close():void;
};
type Entry={handle:string;runId:string;contract:CodexReadOnlyRun;wire?:MockWire;
  attached:boolean;busy:boolean;interruption:'idle'|'sent'|'unknown'};
const unavailable=()=>Error('模拟 Codex 执行未得到确认');
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

/** In-memory proof driver, never used as a real Agent connector. No process or network creation. */
export class CodexMockDriver implements Driver {
  readonly capabilities:DriverCapabilities=Object.freeze({protocolVersion:1,execution:'local',recoveryLookup:true,cancellation:true});
  private readonly workspace:string;
  private readonly makeWire:(observe:(method:string,params:unknown)=>void)=>MockWire;
  private readonly byKey=new Map<string,Entry>();
  private readonly byHandle=new Map<string,Entry>();
  private stopped=false;

  constructor(workspace:string,makeWire:(observe:(method:string,params:unknown)=>void)=>MockWire){
    new CodexReadOnlyRun(workspace); // Validation only: never touches the filesystem.
    this.workspace=workspace;this.makeWire=makeWire;
  }
  private drop(entry:Entry){
    const wire=entry.wire;
    entry.wire=undefined;
    try{wire?.close();}catch{/* Transport detail must not escape the fixture. */}
  }
  async start(request:StartRequest){
    if(this.stopped||!uuid.test(request.runId)||request.idempotencyKey!==request.runId+':start'||
      this.byKey.has(request.idempotencyKey)||this.byKey.size>=64)throw unavailable();
    const contract=new CodexReadOnlyRun(this.workspace);
    const entry:Entry={handle:randomUUID(),runId:request.runId,contract,attached:false,busy:true,interruption:'idle'};
    // Pin attempt before contacting the fixture. An unknown outcome cannot trigger a second start.
    this.byKey.set(request.idempotencyKey,entry);
    try{
      const wire=this.makeWire((method,params)=>{
        if(!this.stopped&&method==='turn/completed')contract.observeCompleted(params);
      });
      if(wire.kind!=='synthetic-codex-wire')throw unavailable();
      entry.wire=wire;
      const opened=contract.requestThread();
      contract.acceptThread(await wire.invoke(opened.method,opened.params));
      if(this.stopped)throw unavailable();
      const turn=contract.requestTurn(request.runId,request.prompt);
      contract.acceptTurn(await wire.invoke(turn.method,turn.params));
      if(this.stopped)throw unavailable();
      entry.attached=true;this.byHandle.set(entry.handle,entry);
      return {externalId:entry.handle};
    }catch{
      this.drop(entry);throw unavailable();
    }finally{entry.busy=false;}
  }
  async lookup(key:string){
    // Only a locally observed start acknowledgement can yield an existing handle.
    // A missing turn ID or a new process is not evidence that nothing ran.
    const entry=this.byKey.get(key);
    return !this.stopped&&entry?.attached?{externalId:entry.handle}:undefined;
  }
  async getStatus(handle:string):Promise<RemoteStatus>{
    const entry=this.byHandle.get(handle);
    if(this.stopped||!entry||entry.busy)throw unavailable();
    entry.busy=true;
    try{
      let snapshot=entry.contract.snapshot();
      if(snapshot.phase!=='terminal'){
        const wire=entry.wire;
        if(!wire)throw unavailable();
        const read=entry.contract.requestStatus();
        let reply:unknown;
        try{reply=await wire.invoke(read.method,read.params);}
        catch{entry.contract.failStatus();throw unavailable();}
        const confirmed=entry.contract.acceptStatus(reply);
        snapshot=entry.contract.snapshot();
        if(!confirmed&&snapshot.phase!=='terminal')throw unavailable();
      }
      if(this.stopped)throw unavailable();
      if(snapshot.phase==='terminal')this.drop(entry);
      switch(snapshot.state){
        case 'succeeded':return {state:'succeeded',summary:'模拟 Codex 已确认完成。'};
        case 'failed':return {state:'failed',summary:'模拟 Codex 已确认失败。'};
        case 'cancelled':return {state:'cancelled'};
        case 'running':return {state:'running'};
      }
      throw unavailable();
    }catch{throw unavailable();}
    finally{entry.busy=false;}
  }
  async requestCancel(handle:string,key:string){
    const entry=this.byHandle.get(handle);
    if(this.stopped||!entry||entry.busy||key!==entry.runId+':cancel')throw unavailable();
    if(entry.contract.snapshot().phase==='terminal'||entry.interruption==='sent')return;
    if(entry.interruption==='unknown'||!entry.wire)throw unavailable();
    entry.busy=true;entry.interruption='unknown';
    try{
      const request=entry.contract.requestInterrupt();
      await entry.wire.invoke(request.method,request.params);
      if(this.stopped)throw unavailable();
      entry.interruption='sent'; // Sending an interrupt is not terminal confirmation.
    }catch{throw unavailable();}
    finally{entry.busy=false;}
  }
  close(){
    this.stopped=true;
    for(const entry of this.byKey.values())this.drop(entry);
    this.byKey.clear();this.byHandle.clear();
  }
}
