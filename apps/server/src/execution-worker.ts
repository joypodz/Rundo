import {z} from 'zod';
import {RemoteStatus,type Principal} from '@rundo/protocol';
import type {ExecutionRepository} from '@rundo/db';
import {decideExecutionTick} from '@rundo/core';
import type {Driver} from '@rundo/agent-drivers';

const RemoteId=z.string().trim().min(1).max(128);

export class ExecutionWorker {
  private readonly store:ExecutionRepository;
  private readonly driver:Driver;
  private readonly driverId:string;
  private readonly active=new Map<string,Promise<Awaited<ReturnType<ExecutionRepository['get']>>>>();
  constructor(store:ExecutionRepository,driver:Driver,driverId:string){
    this.store=store;this.driver=driver;this.driverId=driverId;
  }
  tick(who:Principal,id:string){
    const key=JSON.stringify([who.tenant,who.actor,id]);
    const previous=this.active.get(key);
    if(previous)return previous;
    const work=this.runTick(who,id).finally(()=>this.active.delete(key));
    this.active.set(key,work);
    return work;
  }
  private async runTick(who:Principal,id:string){
    const task=await this.store.get(who,id);
    if(!task||task.driverId!==this.driverId)return task;
    const key=id+':start';
    const decision=decideExecutionTick({state:task.state,pendingApproval:task.approval?.state==='pending',
      externalId:task.externalId,recoveryLookup:Boolean(this.driver.capabilities.recoveryLookup&&this.driver.lookup)});
    if(decision.claimRecovery&&!await this.store.claimRecoveryProbe(who,id))return this.store.get(who,id);
    if(decision.kind==='expire-approval'){
      await this.store.expireApproval(who,id);
      return this.store.get(who,id);
    }
    // Record the attempt before calling the provider. A lost response is ambiguous, not permission to retry.
    if(decision.kind==='try-start' && await this.store.begin(who,id)){
      try{
        const run=await this.driver.start({runId:id,idempotencyKey:key,prompt:task.text},who);
        await this.store.attach(who,id,RemoteId.parse(run.externalId));
      }catch{
        // A lost acknowledgement backs off reconciliation, never schedules another start.
        await this.store.deferRecovery(who,id);
      }
    }else if(decision.kind==='lookup-start'&&this.driver.lookup){
      try{
        const run=await this.driver.lookup(key);
        if(run){await this.store.attach(who,id,RemoteId.parse(run.externalId));await this.store.clearRecovery(who,id);}
        else await this.store.deferRecovery(who,id);
      }catch{await this.store.deferRecovery(who,id);}
    }else if(decision.kind==='defer-recovery'){
      await this.store.deferRecovery(who,id);
    }else if(decision.kind==='poll-existing'){
      const existing=decision.externalId;
      let remote;
      try{remote=RemoteStatus.parse(await this.driver.getStatus(existing));}
      catch{await this.store.deferRecovery(who,id);return this.store.get(who,id);}
      // A cancel request only changes intent. The provider's terminal observation controls the result.
      if(remote.state!=='running')await this.store.finish(who,id,existing,remote);
      else if(task.state==='cancel_requested' && this.driver.capabilities.cancellation && this.driver.requestCancel){
        try{await this.driver.requestCancel(existing,id+':cancel');await this.store.clearRecovery(who,id);}
        catch{await this.store.deferRecovery(who,id);}
      }else{
        await this.store.clearRecovery(who,id);
        if(task.state==='running'&&this.driver.capabilities.mockSteering&&this.driver.steerMock){
          const next=await this.store.claimMockSteer(who,id);
          if(next){
            const execution=next.executionId??existing;
            try{
              if(execution!==existing)throw Error('模拟转向执行已变化');
              await this.driver.steerMock(execution,next.id,next.instruction);
            }catch{
              await this.store.settleMockSteer(who,id,next.id,'review',execution);
              return this.store.get(who,id);
            }
            await this.store.settleMockSteer(who,id,next.id,'acknowledged',execution);
          }
        }
      }
    }
    return this.store.get(who,id);
  }
  async cancel(who:Principal,id:string){
    const task=await this.store.flagCancel(who,id);
    if(task?.state==='cancel_requested')return this.tick(who,id);
    return task;
  }
}
