import type {SandboxProvider,SandboxScope,SandboxCreateOptions,SandboxInstance,SandboxExecRequest,SandboxExecResult,SandboxState} from '../../packages/protocol/src/sandbox.ts';

const idPattern=/^[a-z0-9][a-z0-9-]{0,62}$/;
// One canonical spelling on both case-sensitive and case-insensitive hosts.
const pathSegment=/^[a-z0-9][a-z0-9._-]{0,63}$/;
const maxSandboxes=16,maxLeaseMs=180_000,maxFileBytes=16_384,maxBlobBytes=64_000,maxFiles=8;
type RecordState={scope:SandboxScope;options:SandboxCreateOptions;expiresAt:number;state:SandboxState;generation:number;files:Map<string,Uint8Array>};
const same=(a:SandboxScope,b:SandboxScope)=>a.tenant===b.tenant&&a.actor===b.actor&&a.leaseId===b.leaseId;
const checkPath=(path:string)=>{
  if(typeof path!=='string'||path.length>256||!path.split('/').every(part=>pathSegment.test(part)&&!part.endsWith('.')&&
    !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)))throw Error('无效模拟沙盒路径');
};
const snapshotScope=(scope:SandboxScope):SandboxScope=>{
  const copy={tenant:scope?.tenant,actor:scope?.actor,leaseId:scope?.leaseId};
  if(!Object.values(copy).every(id=>typeof id==='string'&&idPattern.test(id)))throw Error('模拟沙盒作用域无效');
  return copy;
};

/** Local sandbox substitute: never runs a shell or translates input into a provider call. */
export class MockSandboxProvider implements SandboxProvider{
  readonly providerName='mock';
  readonly #records=new Map<string,RecordState>();
  #sequence=0;
  #clock=0;

  readonly #now:()=>number;
  constructor(now:()=>number){this.#now=now;}

  #time(){
    const time=this.#now();
    if(!Number.isSafeInteger(time)||time<this.#clock)throw Error('模拟沙盒时间无效');
    this.#clock=time;
    return time;
  }

  private sweep(now:number){
    for(const [id,row] of this.#records)if(row.expiresAt<=now){
      row.state='destroyed';
      row.files.clear();
      this.#records.delete(id);
    }
  }

  async create(scope:SandboxScope,options:SandboxCreateOptions):Promise<SandboxInstance>{
    const copy=snapshotScope(scope);
    const mode=options?.mode,ttlMs=options?.ttlMs;
    if((mode!=='read-only'&&mode!=='writable')||!Number.isSafeInteger(ttlMs)||ttlMs<1||ttlMs>maxLeaseMs)
      throw Error('模拟沙盒参数无效');
    const now=this.#time();
    this.sweep(now);
    if(this.#records.size>=maxSandboxes||!Number.isSafeInteger(now+ttlMs)||!Number.isSafeInteger(this.#sequence+1))
      throw Error('模拟沙盒已达限额');
    if([...this.#records.values()].some(row=>same(copy,row.scope)))throw Error('模拟沙盒租约已登记');
    const id='fixture-sandbox-'+ ++this.#sequence;
    const row:RecordState={scope:copy,options:{mode,ttlMs},expiresAt:now+ttlMs,
      state:'active',generation:1,files:new Map()};
    this.#records.set(id,row);
    return this.instance(id,row);
  }

  async resume(scope:SandboxScope,id:string):Promise<SandboxInstance>{
    const copy=snapshotScope(scope);
    this.sweep(this.#time());
    const row=this.#records.get(id);
    if(!row||!same(copy,row.scope)||row.state!=='paused')throw Error('没有可继续的模拟沙盒');
    row.state='active';row.generation++;
    return this.instance(id,row);
  }

  private instance(id:string,row:RecordState):SandboxInstance{
    const generation=row.generation;
    const guard=()=>{
      this.sweep(this.#time());
      if(this.#records.get(id)!==row||row.generation!==generation||row.state!=='active')
        throw Error('模拟沙盒状态不允许');
    };
    return Object.freeze({
      id,mode:row.options.mode,
      async exec(request:SandboxExecRequest):Promise<SandboxExecResult>{
        guard();
        const timeout=request?.timeoutMs;
        if(!request||Object.getPrototypeOf(request)!==Object.prototype||
          Reflect.ownKeys(request).some(key=>key!=='operation'&&key!=='timeoutMs')||
          !Object.hasOwn(request,'operation')||request.operation!=='fixture-status'||
          (timeout!==undefined&&(!Number.isSafeInteger(timeout)||timeout<1||timeout>5000)))
          throw Error('替身不执行任意命令');
        return {exitCode:0,stdout:'synthetic status only',stderr:'',mockOnly:true};
      },
      async readFile(path:string){
        guard();checkPath(path);
        const stored=row.files.get(path);
        if(!stored)throw Error('不存在模拟文件');
        return stored.slice();
      },
      async writeFile(path:string,contents:Uint8Array){
        guard();checkPath(path);
        if(row.options.mode!=='writable')throw Error('只读模拟沙盒不能写入');
        if(!(contents instanceof Uint8Array)||contents.byteLength>maxFileBytes)throw Error('模拟文件过大');
        const existing=row.files.get(path);
        const size=[...row.files.values()].reduce((sum,part)=>sum+part.byteLength,0);
        if((!existing&&row.files.size>=maxFiles)||size-(existing?.byteLength??0)+contents.byteLength>maxBlobBytes)
          throw Error('模拟文件超出限额');
        row.files.set(path,Uint8Array.from(contents));
      },
      async pause(){guard();row.state='paused';},
      destroy:async()=>{
        this.sweep(this.#time());
        if(row.generation!==generation)throw Error('模拟沙盒状态不允许');
        if(row.state==='destroyed')return;
        row.state='destroyed';row.files.clear();this.#records.delete(id);
      },
    });
  }
}
