import {previewSteeringDriver} from './mock-steering-capability.ts';
import { ApprovalDecision,ExternalScope,Inbound,ProtocolFixtureSources,MockChildRequest,MockFragmentPrefix,MockScheduleInstallation,MockWebDirectPrefix,MockWebPlanPrefix,MockWebProjectPrefix,MockWebReferencedPrefix,Principal } from '../../../../apps/server/test-dependencies.ts';
import { Conflict, type Ledger, type Task } from '../../../../apps/server/test-dependencies.ts';
import type { Driver } from '../../../../apps/server/test-dependencies.ts';

import {ExecutionWorker,type RunningWorkHook} from '../../../../apps/server/src/execution-worker.ts';

export class ControlPlane {
  readonly ledger:Ledger;
  private readonly worker:ExecutionWorker<Task>;
  readonly driver:Driver;
  readonly driverId:string;
  readonly allowMockChildren:boolean;
  readonly approvalPolicy?: (who:Principal,event:Inbound)=>number|undefined;
  constructor(ledger:Ledger,driver:Driver,driverId:string,approvalPolicy?: (who:Principal,event:Inbound)=>number|undefined,allowMockChildren=false,onRunning?:RunningWorkHook){
    this.worker=new ExecutionWorker(ledger,driver,driverId,onRunning);
    this.ledger=ledger;this.driver=driver;this.driverId=driverId;this.approvalPolicy=approvalPolicy;this.allowMockChildren=allowMockChildren;
  }
  receive(who:Principal,event:unknown){
    const actor=Principal.parse(who),input=Inbound.parse(event);
    if(input.messageId.startsWith(MockWebPlanPrefix)||input.messageId.startsWith(MockWebDirectPrefix)||input.messageId.startsWith(MockWebProjectPrefix)||input.messageId.startsWith(MockWebReferencedPrefix))throw new Conflict('此接单标识仅用于内部模拟计划');
    if(input.installation===MockScheduleInstallation)throw new Conflict('此接单命名空间仅用于内部模拟定时任务');
    if(ExternalScope.safeParse({tenant:actor.tenant,channel:input.channel,installation:input.installation}).success)
      throw new Conflict('外部消息必须经专用适配器验证');
    return this.accept(actor,input,false);
  }
  // Called only by adapters after authenticating delivery and mapping the external actor.
  receiveExternal(scope:ExternalScope,who:Principal,event:unknown,authorize:(who:Principal,event:Inbound)=>boolean){
    const source=ExternalScope.parse(scope),actor=Object.freeze(Principal.parse(who)),input=Object.freeze(Inbound.parse(event));
    if(scope.channel==='github'&&scope.installation===ProtocolFixtureSources.github.installation)
      throw new Conflict('GitHub 模拟安装需要专用签名接单');
    if(input.messageId.startsWith(MockFragmentPrefix))throw new Conflict('此消息标识仅用于内部片段聚合');
    if(source.tenant!==actor.tenant||source.channel!==input.channel||source.installation!==input.installation||!authorize(actor,input))return undefined;
    return this.accept(actor,input,true);
  }
  receiveMockGitHub(who:Principal,event:unknown,delivery:string){
    if(this.driverId!=='preview-mock')throw new Conflict('GitHub 模拟接单不能执行真实 Agent');
    const actor=Principal.parse(who),input=Inbound.parse(event);
    const ttl=this.approvalPolicy?.(actor,input)??900_000;
    return this.ledger.receiveMockGitHub(actor,input,delivery,Math.min(ttl,900_000));
  }
  stopMockGitHub(who:Principal,event:unknown,delivery:string,id:string){
    if(this.driverId!=='preview-mock')throw new Conflict('GitHub 模拟控制不能影响真实 Agent');
    return this.ledger.stopMockGitHub(Principal.parse(who),Inbound.parse(event),delivery,id);
  }
  private accept(actor:Principal,input:Inbound,external:boolean){
    const ttl=this.approvalPolicy?.(actor,input);
    if(ttl!==undefined && (!Number.isSafeInteger(ttl)||ttl<=0||ttl>86_400_000))throw new Error('审批期限配置无效');
    return this.ledger.receive(actor,input,this.driverId,ttl,external);
  }
  spawnMockChild(who:Principal,parentId:string,input:unknown){
    if(!this.allowMockChildren||this.get(who,parentId)?.installation===MockScheduleInstallation)return undefined;
    return this.ledger.spawnChild(Principal.parse(who),parentId,MockChildRequest.parse(input),this.driverId);
  }
  submitMockSteer(who:Principal,id:string,requestId:string,text:string,origin:'operator'|'delegated'='operator'){
    if(!previewSteeringDriver(this.driver)||this.get(who,id)?.installation===MockScheduleInstallation)return undefined;
    return this.ledger.enqueueMockSteer(who,id,requestId,text,this.driverId,origin);
  }
  approve(who:Principal,id:string,input:unknown){return this.ledger.decideApproval(who,id,ApprovalDecision.parse(input));}
  get(who:Principal,id:string){return this.ledger.get(who,id);}
  tick(who:Principal,id:string){return this.worker.tick(who,id);}
  cancel(who:Principal,id:string){return this.worker.cancel(who,id);}
}
