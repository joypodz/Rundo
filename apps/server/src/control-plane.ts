import { z } from 'zod';
import { Inbound,Principal,RemoteStatus } from '@rundo/protocol';
import type { Ledger } from '@rundo/db';
import type { Driver } from '@rundo/agent-drivers';

const RemoteId=z.string().trim().min(1).max(128);

export class ControlPlane {
  readonly ledger:Ledger;
  readonly driver:Driver;
  readonly driverId:string;
  constructor(ledger:Ledger,driver:Driver,driverId:string){this.ledger=ledger;this.driver=driver;this.driverId=driverId;}
  receive(who:Principal,event:unknown){return this.ledger.receive(Principal.parse(who),Inbound.parse(event),this.driverId);}
  get(who:Principal,id:string){return this.ledger.get(who,id);}
  async tick(who:Principal,id:string){
    const task=this.get(who,id);
    if(!task||task.driverId!==this.driverId)return task;
    const key=id+':start';
    if(task.state==='queued' && this.ledger.begin(who,id)){
      try{
        const run=await this.driver.start({runId:id,idempotencyKey:key,prompt:task.text});
        this.ledger.attach(who,id,RemoteId.parse(run.externalId));
      }catch{/* Ambiguous. Keep submitting; reconciliation never issues a second start. */}
    }else if(task.state==='submitting' && this.driver.capabilities.recoveryLookup && this.driver.lookup){
      try{
        const run=await this.driver.lookup(key);
        if(run)this.ledger.attach(who,id,RemoteId.parse(run.externalId));
      }catch{/* Keep original attempt pending for later reconciliation. */}
    }else if(task.externalId && (task.state==='running'||task.state==='cancel_requested')){
      let remote;
      try{remote=RemoteStatus.parse(await this.driver.getStatus(task.externalId));}
      catch{return this.get(who,id);}
      if(remote.state!=='running')this.ledger.finish(who,id,task.externalId,remote);
      else if(task.state==='cancel_requested' && this.driver.capabilities.cancellation && this.driver.requestCancel){
        try{await this.driver.requestCancel(task.externalId,id+':cancel');}
        catch{/* An unknown acknowledgement does not change task state. */}
      }
    }
    return this.get(who,id);
  }
  async cancel(who:Principal,id:string){
    const task=this.ledger.flagCancel(who,id);
    if(task?.state==='cancel_requested')return this.tick(who,id);
    return task;
  }
}
