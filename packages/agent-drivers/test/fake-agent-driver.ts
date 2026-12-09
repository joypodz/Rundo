import type {Driver, DriverCapabilities, StartRequest} from '../src/index.ts';
import type {RemoteStatus} from '@rundo/protocol';

export type FakeScenario='stream'|'approval'|'artifact'|'failure'|'timeout';
export type FakeDriverEvent=(
  | {kind:'text';text:string}
  | {kind:'approval';operation:'read';path:string}
  | {kind:'artifact';path:string;contents:string}
) & {externalId:string};

type FakeRun={
  externalId:string;request:StartRequest;phase:number;approval?:boolean;terminal?:RemoteStatus;
};

/** Deterministic, test-only driver: polling advances one step, with no timers, I/O or provider account. */
export class FakeAgentDriver implements Driver {
  readonly capabilities:DriverCapabilities=Object.freeze({
    protocolVersion:1,execution:'hosted',recoveryLookup:true,cancellation:true,
  });
  readonly #scenario:FakeScenario;
  readonly #onEvent?:((event:FakeDriverEvent)=>void)|undefined;
  readonly #byKey=new Map<string,FakeRun>();
  readonly #byId=new Map<string,FakeRun>();

  constructor(options:{scenario?:FakeScenario;onEvent?:(event:FakeDriverEvent)=>void}={}){
    this.#scenario=options.scenario??'stream';
    this.#onEvent=options.onEvent;
  }

  async start(request:StartRequest){
    const previous=this.#byKey.get(request.idempotencyKey);
    if(previous){
      if(previous.request.runId!==request.runId||previous.request.prompt!==request.prompt)
        throw Error('Fake start request changed for an existing idempotency key');
      return {externalId:previous.externalId};
    }
    const externalId='fixture-'+(this.#byId.size+1);
    const run={externalId,request:{...request},phase:0};
    this.#byKey.set(request.idempotencyKey,run);
    this.#byId.set(externalId,run);
    return {externalId};
  }

  async lookup(idempotencyKey:string){
    const run=this.#byKey.get(idempotencyKey);
    return run?{externalId:run.externalId}:undefined;
  }

  #run(externalId:string){
    const run=this.#byId.get(externalId);
    if(!run)throw Error('Unknown fake run');
    return run;
  }

  respondToApproval(externalId:string,approved:boolean){
    const run=this.#run(externalId);
    if(this.#scenario!=='approval'||run.phase!==1||run.approval!==undefined||run.terminal)
      throw Error('No fake tool approval is pending');
    run.approval=approved;
  }

  async requestCancel(externalId:string,_idempotencyKey:string){
    this.#run(externalId).terminal??={state:'cancelled'};
  }

  async getStatus(externalId:string):Promise<RemoteStatus>{
    const run=this.#run(externalId);
    if(run.terminal)return {...run.terminal};
    switch(this.#scenario){
      case 'stream': {
        const chunks=['收到：',run.request.prompt];
        const text=chunks[run.phase++];
        if(text!==undefined){this.#onEvent?.({externalId,kind:'text',text});break;}
        run.terminal={state:'succeeded',summary:chunks.join('').slice(0,12_000)};
        break;
      }
      case 'approval': {
        if(run.phase===0){
          run.phase=1;
          this.#onEvent?.({externalId,kind:'approval',operation:'read',path:'approval.txt'});
        }else if(run.approval!==undefined){
          run.terminal=run.approval?{state:'succeeded',summary:'模拟工具操作已批准'}:
            {state:'failed',summary:'模拟工具操作已拒绝'};
        }
        break;
      }
      case 'artifact': {
        if(run.phase++===0){
          this.#onEvent?.({externalId,kind:'artifact',path:'fixture.txt',contents:'模拟产物\n'});
        }else run.terminal={state:'succeeded',summary:'模拟产物：fixture.txt'};
        break;
      }
      case 'failure':
        run.terminal={state:'failed',summary:'模拟执行失败'};
        break;
      case 'timeout':
        if(++run.phase>=3)run.terminal={state:'failed',summary:'模拟执行超时'};
        break;
    }
    return run.terminal?{...run.terminal}:{state:'running'};
  }
}
