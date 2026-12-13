import {z} from 'zod';
import {RemoteStatus} from '@rundo/protocol/execution';
import type {Principal} from '@rundo/protocol';
import type {ExecutionRepository,Task} from '@rundo/db';
import {decideExecutionTick} from '@rundo/core';
import type {Driver} from '@rundo/agent-drivers';

export type RunningWorkHook=(who:Principal,id:string,externalId:string)=>Promise<void>;

const RemoteId=z.string().trim().min(1).max(128);

// A repository may conclusively fence a never-sent local attempt. An
// exception, probe timeout or a missing run handle alone proves nothing.
type UnattachedStart=(who:Principal,task:Task,event:'start-error'|'probe')=>Promise<boolean>;

export class ExecutionWorker<T extends Task=Task> {
  private readonly store:ExecutionRepository<T>;
  private readonly driver:Driver;
  private readonly driverId:string;
  private readonly onRunning?:RunningWorkHook;
  private readonly begin:ExecutionRepository['begin'];
  private readonly settleUnattached?:UnattachedStart;
  private readonly active=new Map<string,Promise<T|undefined>>();
  constructor(store:ExecutionRepository<T>,driver:Driver,driverId:string,onRunning?:RunningWorkHook,begin?:ExecutionRepository['begin'],settleUnattached?:UnattachedStart){
    this.settleUnattached=settleUnattached;
    this.begin=begin??((who,id)=>store.begin(who,id));
    this.store=store;this.driver=driver;this.driverId=driverId;this.onRunning=onRunning;
  }
  tick(who:Principal,id:string){
    // Coalesce concurrent polls within this worker; cross-process claims belong to the repository.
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
    // Claim the recovery probe in storage so two workers cannot both reconcile the same attempt.
    if(decision.claimRecovery&&!await this.store.claimRecoveryProbe(who,id))return this.store.get(who,id);
    if(decision.kind==='expire-approval'){
      await this.store.expireApproval(who,id);
      return this.store.get(who,id);
    }
    // Record the attempt before calling the provider. A lost response is ambiguous, not permission to retry.
    if(decision.kind==='try-start' && await this.begin(who,id)){
      try{
        const run=await this.driver.start({runId:id,idempotencyKey:key,prompt:task.text},who);
        await this.store.attach(who,id,RemoteId.parse(run.externalId));
      }catch{
        // A typed pre-prompt refusal may already be durably terminal. Do not schedule
        // reconciliation for that case; lost acknowledgements still back off, never restart.
        const live=await this.store.get(who,id);
        if(live?.state==='submitting'&&!await this.settleUnattached?.(who,live,'start-error'))await this.store.deferRecovery(who,id);
      }
    }else if(decision.kind==='lookup-start'&&this.driver.lookup){
      try{
        const run=await this.driver.lookup(key);
        if(run){await this.store.attach(who,id,RemoteId.parse(run.externalId));await this.store.clearRecovery(who,id);}
        else await this.store.deferRecovery(who,id);
      }catch{await this.store.deferRecovery(who,id);}
    }else if(decision.kind==='defer-recovery'){
      if(!await this.settleUnattached?.(who,task,'probe'))await this.store.deferRecovery(who,id);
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
        if(task.state==='running')await this.onRunning?.(who,id,existing);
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
