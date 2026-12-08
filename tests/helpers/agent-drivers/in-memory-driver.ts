import type {PreviewDriverCapabilities} from '../../../apps/server/src/mock-steering-capability.ts';
import { randomUUID } from 'node:crypto';
import type { Driver,  StartRequest } from '../../../packages/agent-drivers/src/index.ts';
import type { RemoteStatus } from '../../../packages/protocol/src/index.ts';

export class MockDriver implements Driver {
  readonly capabilities:PreviewDriverCapabilities={protocolVersion:1,execution:'hosted',recoveryLookup:true,cancellation:true,mockSteering:true};
  readonly executions=new Map<string,RemoteStatus>();
  readonly keys=new Map<string,string>();
  loseStartReply=false;
  starts=0;
  async start({idempotencyKey}:StartRequest){
    const already=this.keys.get(idempotencyKey);
    if(already)return {externalId:already};
    const externalId=randomUUID();
    this.starts++;
    this.executions.set(externalId,{state:'running'});
    this.keys.set(idempotencyKey,externalId);
    if(this.loseStartReply){this.loseStartReply=false;throw new Error('ack lost');}
    return {externalId};
  }
  async lookup(idempotencyKey:string){
    const externalId=this.keys.get(idempotencyKey);
    return externalId?{externalId}:undefined;
  }
  async getStatus(externalId:string){
    const status=this.executions.get(externalId);
    if(!status)throw new Error('Unknown execution');
    return status;
  }
  async requestCancel(externalId:string){
    if(!this.executions.has(externalId))throw new Error('Unknown execution');
    // The transport accepted the request; only a later remote status is authoritative.
  }
  async steerMock(externalId:string,_requestId:string,_text:string){
    if(this.executions.get(externalId)?.state!=='running')throw new Error('Execution is no longer running');
    // Acknowledge only, never interpret text or invoke a tool in this fixture.
  }
  finish(externalId:string,state:'succeeded'|'cancelled'='succeeded'){
    if(!this.executions.has(externalId))throw new Error('Unknown execution');
    this.executions.set(externalId,state==='succeeded'?{state,summary:'模拟完成，无真实代码变更。'}:{state});
  }
}
