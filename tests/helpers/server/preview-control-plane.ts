import {previewSteeringDriver} from '../../../apps/server/src/mock-steering-capability.ts';
import type {Driver} from '../../../packages/agent-drivers/src/index.ts';
import type {Principal,Inbound} from '../../../packages/protocol/src/index.ts';
import type {Ledger} from '../../../packages/db/src/index.ts';
import type {RunningWorkHook} from '../../../apps/server/src/execution-worker.ts';
import {ControlPlane} from '../../../apps/server/src/control-plane.ts';

type Maybe<T>=T|Promise<T>;
type FixtureRepository={
  claimMockSteer(who:Principal,id:string):Maybe<{id:string;instruction:string;executionId?:string}|undefined>;
  settleMockSteer(who:Principal,taskId:string,id:string,state:'acknowledged'|'review',executionId?:string):Maybe<void>;
};

export function previewSteeringHook(repository:FixtureRepository,driver:Driver):RunningWorkHook{
  return async(who,id,externalId)=>{
    const steering=previewSteeringDriver(driver);
    if(!steering)return;
    const next=await repository.claimMockSteer(who,id);
    if(!next)return;
    const execution=next.executionId??externalId;
    try{
      if(execution!==externalId)throw Error('模拟转向执行已变化');
      await steering.steerMock(execution,next.id,next.instruction);
    }catch{
      await repository.settleMockSteer(who,id,next.id,'review',execution);
      return;
    }
    await repository.settleMockSteer(who,id,next.id,'acknowledged',execution);
  };
}

export function previewControlPlane(ledger:Ledger,driver:Driver,id:string,
  policy?: (who:Principal,event:Inbound)=>number|undefined,children=false,
){
  return new ControlPlane(ledger,driver,id,policy,children,previewSteeringHook(ledger,driver));
}
