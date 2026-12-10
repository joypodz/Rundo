import type {Driver} from '@rundo/agent-drivers';
import type {ExecutionRepository} from '@rundo/db';
import type {Principal} from '@rundo/protocol';
import {ExecutionWorker} from './execution-worker.ts';

export function createHostedPluginWorker(store:ExecutionRepository,driverId:string,owner:Principal,driver:Driver,acceptsNewRun=()=>true){
  if(driver.capabilities.execution!=='hosted')throw Error('扩展必须声明托管执行');
  const guarded:Driver={
    capabilities:Object.freeze({...driver.capabilities}),
    async start(request,who){
      if(!who||who.tenant!==owner.tenant||who.actor!==owner.actor)throw Error('扩展任务未获授权');
      const current=await store.get(owner,request.runId);
      if(!current||current.tenant!==owner.tenant||current.actor!==owner.actor||current.driverId!==driverId||
        current.channel!=='web'||current.installation!=='runtime'||current.thread!=='direct'||
        current.state!=='submitting'||current.cancelPending!==0||current.approval?.state!=='approved'||
        current.text!==request.prompt||request.idempotencyKey!==current.id+':start')
        throw Error('扩展任务未获授权');
      // The extension receives the approved prompt, not the request, owner token, or workspace grant.
      return driver.start(Object.freeze({...request}),owner);
    },
    lookup:driver.lookup?.bind(driver),
    getStatus:driver.getStatus.bind(driver),
    requestCancel:driver.requestCancel?.bind(driver),
  };
  return {worker:new ExecutionWorker(store,guarded,driverId),acceptsNewRun,async close(){}};
}
