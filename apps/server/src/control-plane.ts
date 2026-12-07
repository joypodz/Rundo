import { z } from 'zod';
import { ApprovalDecision,ExternalScope,Inbound,MockChildRequest,Principal,RemoteStatus } from '@rundo/protocol';
import { Conflict, type Ledger } from '@rundo/db';
import type { Driver } from '@rundo/agent-drivers';

const RemoteId=z.string().trim().min(1).max(128);

export class ControlPlane {
  readonly ledger:Ledger;
  readonly driver:Driver;
  readonly driverId:string;
  readonly allowMockChildren:boolean;
  readonly approvalPolicy?: (who:Principal,event:Inbound)=>number|undefined;
  constructor(ledger:Ledger,driver:Driver,driverId:string,approvalPolicy?: (who:Principal,event:Inbound)=>number|undefined,allowMockChildren=false){
    this.ledger=ledger;this.driver=driver;this.driverId=driverId;this.approvalPolicy=approvalPolicy;this.allowMockChildren=allowMockChildren;
  }
  receive(who:Principal,event:unknown){
    const actor=Principal.parse(who),input=Inbound.parse(event);
    if(ExternalScope.safeParse({tenant:actor.tenant,channel:input.channel,installation:input.installation}).success)
      throw new Conflict('外部消息必须经专用适配器验证');
    return this.accept(actor,input,false);
  }
  // Called only by adapters after authenticating delivery and mapping the external actor.
  receiveExternal(scope:ExternalScope,who:Principal,event:unknown,authorize:(who:Principal,event:Inbound)=>boolean){
    const source=ExternalScope.parse(scope),actor=Object.freeze(Principal.parse(who)),input=Object.freeze(Inbound.parse(event));
    if(source.tenant!==actor.tenant||source.channel!==input.channel||source.installation!==input.installation||!authorize(actor,input))return undefined;
    return this.accept(actor,input,true);
  }
  private accept(actor:Principal,input:Inbound,external:boolean){
    const ttl=this.approvalPolicy?.(actor,input);
    if(ttl!==undefined && (!Number.isSafeInteger(ttl)||ttl<=0||ttl>86_400_000))throw new Error('审批期限配置无效');
    return this.ledger.receive(actor,input,this.driverId,ttl,external);
  }
  spawnMockChild(who:Principal,parentId:string,input:unknown){
    if(!this.allowMockChildren)return undefined;
    return this.ledger.spawnChild(Principal.parse(who),parentId,MockChildRequest.parse(input),this.driverId);
  }
  submitMockSteer(who:Principal,id:string,requestId:string,text:string){
    if(!this.driver.capabilities.mockSteering||!this.driver.steerMock)return undefined;
    return this.ledger.enqueueMockSteer(who,id,requestId,text,this.driverId);
  }
  approve(who:Principal,id:string,input:unknown){return this.ledger.decideApproval(who,id,ApprovalDecision.parse(input));}
  get(who:Principal,id:string){return this.ledger.get(who,id);}
  async tick(who:Principal,id:string){
    const task=this.get(who,id);
    if(!task||task.driverId!==this.driverId)return task;
    const key=id+':start';
    if(task.state==='queued' && task.approval?.state==='pending'){
      this.ledger.expireApproval(who,id);
      return this.get(who,id);
    }
    // Record the attempt before calling the provider. A lost response is ambiguous, not permission to retry.
    if(task.state==='queued' && this.ledger.begin(who,id)){
      try{
        const run=await this.driver.start({runId:id,idempotencyKey:key,prompt:task.text});
        this.ledger.attach(who,id,RemoteId.parse(run.externalId));
      }catch{
        // A lost acknowledgement backs off reconciliation, never schedules another start.
        this.ledger.deferRecovery(who,id);
      }
    }else if(task.state==='submitting' && this.driver.capabilities.recoveryLookup && this.driver.lookup){
      try{
        const run=await this.driver.lookup(key);
        if(run){this.ledger.attach(who,id,RemoteId.parse(run.externalId));this.ledger.clearRecovery(who,id);}
        else this.ledger.deferRecovery(who,id);
      }catch{this.ledger.deferRecovery(who,id);}
    }else if(task.externalId && (task.state==='running'||task.state==='cancel_requested')){
      let remote;
      try{remote=RemoteStatus.parse(await this.driver.getStatus(task.externalId));}
      catch{this.ledger.deferRecovery(who,id);return this.get(who,id);}
      // A cancel request only changes intent. The provider's terminal observation controls the result.
      if(remote.state!=='running')this.ledger.finish(who,id,task.externalId,remote);
      else if(task.state==='cancel_requested' && this.driver.capabilities.cancellation && this.driver.requestCancel){
        try{await this.driver.requestCancel(task.externalId,id+':cancel');this.ledger.clearRecovery(who,id);}
        catch{this.ledger.deferRecovery(who,id);}
      }else{
        this.ledger.clearRecovery(who,id);
        if(task.state==='running'&&this.driver.capabilities.mockSteering&&this.driver.steerMock){
          const next=this.ledger.claimMockSteer(who,id);
          if(next){
            try{await this.driver.steerMock(task.externalId,next.id,next.instruction);}
            catch{this.ledger.settleMockSteer(who,id,next.id,'review');return this.get(who,id);}
            this.ledger.settleMockSteer(who,id,next.id,'acknowledged');
          }
        }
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
