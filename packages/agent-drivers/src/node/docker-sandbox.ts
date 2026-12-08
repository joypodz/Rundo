import {spawn} from 'node:child_process';
import {lstat,realpath} from 'node:fs/promises';
import {isAbsolute} from 'node:path';
import {randomUUID} from 'node:crypto';
import type {SandboxCreateOptions,SandboxExecRequest,SandboxInstance,SandboxMode,SandboxProvider,SandboxScope}
  from '@rundo/protocol/sandbox';

type Exit=Readonly<{code:number;stdout:Uint8Array;stderr:Uint8Array}>;
export type DockerTransport=(args:readonly string[],options:Readonly<{timeoutMs:number;stdin?:Uint8Array}>)=>Promise<Exit>;
type Operation=Readonly<{argv:readonly string[];mutating:boolean}>;
type Config=Readonly<{image:string;operations:Readonly<Record<string,Operation>>;
  approve(scope:SandboxScope,operation:string,reference:string):boolean;now?:()=>number}>;
type Row={id:string;container:string;scope:SandboxScope;mode:SandboxMode;end:number;generation:number;
  state:'active'|'paused'|'destroyed';work:Promise<unknown>;timer?:ReturnType<typeof setTimeout>};
const denial=()=>Error('本机 Docker 沙盒操作未确认');
const token=/^[a-z][a-z0-9-]{0,63}$/;
const filename=/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,59}(?:\.[a-zA-Z0-9]{1,10})?$/;
const containerId=/^[a-f0-9]{64}$/;
const maxFile=16_384,maxTtl=180_000;
const same=(a:SandboxScope,b:SandboxScope)=>a.tenant===b.tenant&&a.actor===b.actor&&a.leaseId===b.leaseId;
const decoder=new TextDecoder('utf-8',{fatal:true});
// A trusted image supplies /bin/sleep and this fixed /usr/bin/python3 helper. Names are passed as argv.
const fileOp=`import os, stat, sys
mode, name = sys.argv[1:]
root = os.open('/work', os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
flags = (os.O_RDONLY if mode == 'read' else os.O_WRONLY | os.O_CREAT) | os.O_NOFOLLOW | os.O_NONBLOCK
f = os.open(name, flags, 0o600, dir_fd=root)
info = os.fstat(f)
if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
    raise ValueError('nonregular')
if mode == 'read':
    block = os.fdopen(f, 'rb').read(16385)
    if len(block) > 16384:
        raise ValueError('oversize')
    sys.stdout.buffer.write(block)
else:
    block = sys.stdin.buffer.read(16385)
    if len(block) > 16384:
        raise ValueError('oversize')
    os.ftruncate(f, 0)
    with os.fdopen(f, 'wb') as out:
        out.write(block)
`;
const inside=(path:string)=>{
  if(typeof path!=='string'||!filename.test(path)||/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:[.]|$)/i.test(path))throw denial();
  return path;
};

export class LocalDockerSandbox implements SandboxProvider{
  readonly providerName='docker' as const;
  readonly #run:DockerTransport;
  readonly #config:Config;
  readonly #rows=new Map<string,Row>();
  readonly #pending=new Set<string>();
  #clock=0;
  constructor(config:Config,transport:DockerTransport){
    if(!/^sha256:[a-f0-9]{64}$/.test(config.image))throw denial();
    // Only operator-defined executable/argument vectors are accepted. This provider never assembles a shell command.
    const operations=Object.create(null) as Record<string,Operation>;
    for(const [name,operation] of Object.entries(config.operations)){
      if(Object.keys(operations).length>=32||!token.test(name)||typeof operation?.mutating!=='boolean'||
        !Array.isArray(operation.argv)||operation.argv.length<1||operation.argv.length>12||
        !/^\/(?:usr\/)?bin\/[a-zA-Z0-9_-]{1,64}$/.test(operation.argv[0]??'')||
        /\/(?:sh|bash|dash|zsh|ksh|ash|fish)$/.test(operation.argv[0]!)||
        operation.argv.some(arg=>typeof arg!=='string'||arg.length>256||/[\x00-\x1f\x7f]/.test(arg)))throw denial();
      operations[name]=Object.freeze({argv:Object.freeze([...operation.argv]),mutating:operation.mutating});
    }
    this.#config=Object.freeze({...config,operations:Object.freeze(operations)});this.#run=transport;
  }
  #time(){const now=(this.#config.now??Date.now)();if(!Number.isSafeInteger(now)||now<0||now>Number.MAX_SAFE_INTEGER-maxTtl)throw denial();return this.#clock=Math.max(now,this.#clock);}
  async #command(args:readonly string[],timeoutMs=3000,stdin?:Uint8Array){
    if(!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>5000)throw denial();
    const out=await this.#run(Object.freeze([...args]),{timeoutMs,stdin});
    if(!Number.isSafeInteger(out?.code)||out.code<0||out.code>255||
      !(out.stdout instanceof Uint8Array)||!(out.stderr instanceof Uint8Array)||
      out.stdout.byteLength>maxFile||out.stderr.byteLength>maxFile)throw denial();
    return out;
  }
  async #ok(args:readonly string[],timeout=3000,stdin?:Uint8Array){
    const output=await this.#command(args,timeout,stdin);
    if(output.code!==0)throw denial();
    return output.stdout;
  }
  #serialize<T>(row:Row,run:()=>Promise<T>){
    const next=row.work.then(run);
    row.work=next.catch(()=>undefined);
    return next;
  }
  #drop(row:Row){
    row.state='destroyed';clearTimeout(row.timer);
    // An ambiguous deletion fences this scope. Only this precise container can be retried.
    return this.#serialize(row,async()=>{
      if(!this.#rows.has(row.id))return;
      await this.#ok(['rm','-f',row.container]);
      this.#rows.delete(row.id);
    });
  }
  async create(scope:SandboxScope,options:SandboxCreateOptions):Promise<SandboxInstance>{
    const fixed=Object.freeze({tenant:scope?.tenant,actor:scope?.actor,leaseId:scope?.leaseId});
    if(!Object.values(fixed).every(value=>typeof value==='string'&&token.test(value))||
      !Number.isSafeInteger(options?.ttlMs)||options.ttlMs<1||options.ttlMs>maxTtl||
      !['read-only','writable'].includes(options?.mode))throw denial();
    const {ttlMs,mode}=options,key=JSON.stringify(fixed),end=this.#time()+ttlMs;
    if(this.#pending.has(key)||this.#rows.size+this.#pending.size>=16||[...this.#rows.values()].some(row=>same(row.scope,fixed)))
      throw denial();
    const id='rundo-sbx-'+randomUUID();
    this.#pending.add(key);
    let launchAttempted=false;
    try{
      const volumes=JSON.parse(decoder.decode(await this.#ok(['image','inspect','--format','{{json .Config.Volumes}}',this.#config.image])));
      if(volumes!==null&&(typeof volumes!=='object'||Array.isArray(volumes)||Object.keys(volumes).length))throw denial();
      const args=['run','-d','--rm','--pull=never','--network=none','--read-only','--no-healthcheck','--cap-drop=ALL',
        '--security-opt=no-new-privileges','--pids-limit=32','--memory=128m','--cpus=0.5','--user=65534:65534',
        '--name',id,'--entrypoint','/bin/sleep',
        ...(mode==='writable'?['--tmpfs','/work:rw,noexec,nosuid,nodev,size=64k,mode=0700,uid=65534,gid=65534']:[]),
        this.#config.image,String(Math.ceil(ttlMs/1000)+2)];
      launchAttempted=true;
      const container=decoder.decode(await this.#ok(args)).trim();
      const remaining=end-this.#time();
      if(!containerId.test(container)||remaining<=0)throw denial();
      const row:Row={id,container,scope:fixed,mode,end,generation:1,state:'active',work:Promise.resolve()};
      row.timer=setTimeout(()=>{void this.#drop(row).catch(()=>{});},remaining);row.timer.unref();
      this.#rows.set(id,row);
      return this.#instance(row);
    }catch{
      // A lost create receipt only allows cleaning up this fresh, private random name.
      if(launchAttempted)await this.#ok(['rm','-f',id]).catch(()=>{});
      throw denial();
    }finally{this.#pending.delete(key);}
  }
  async resume(scope:SandboxScope,id:string){
    const row=this.#rows.get(id);
    if(!row||!same(row.scope,scope))throw denial();
    return this.#serialize(row,async()=>{
      if(row.state!=='paused'||this.#time()>=row.end)throw denial();
      await this.#ok(['unpause',row.container]);
      if(this.#time()>=row.end||(row.state as Row['state'])!=='paused'){void this.#drop(row).catch(()=>{});throw denial();}
      row.state='active';++row.generation;
      return this.#instance(row);
    });
  }
  #instance(row:Row):SandboxInstance{
    const version=row.generation;
    const active=()=>row.state==='active'&&row.generation===version&&this.#time()<row.end;
    const execute=async<T>(body:()=>Promise<T>)=>this.#serialize(row,async()=>{
      if(!active())throw denial();
      const result=await body();
      if(!active())throw denial();
      return result;
    });
    return Object.freeze({
      id:row.id,mode:row.mode,
      exec:({operation,approvalRef,timeoutMs=1000}:SandboxExecRequest)=>execute(async()=>{
        const action=this.#config.operations[operation];
        if(!action||!approvalRef||typeof approvalRef!=='string'||!token.test(approvalRef)||
          !Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>5000||
          (row.mode==='read-only'&&action.mutating)||!this.#config.approve(row.scope,operation,approvalRef))throw denial();
        const out=await this.#command(['exec',row.container,...action.argv],Math.min(timeoutMs,row.end-this.#time()));
        return {exitCode:out.code,stdout:decoder.decode(out.stdout),stderr:decoder.decode(out.stderr),mockOnly:false};
      }),
      writeFile:(path:string,contents:Uint8Array)=>{
        if(!(contents instanceof Uint8Array)||contents.byteLength>maxFile||row.mode!=='writable')return Promise.reject(denial());
        const target=inside(path),bytes=Uint8Array.from(contents);
        return execute(async()=>{await this.#ok(['exec','-i',row.container,'/usr/bin/python3','-I','-c',fileOp,'write',target],1000,bytes);});
      },
      readFile:(path:string)=>execute(async()=>Uint8Array.from(await this.#ok(['exec',row.container,'/usr/bin/python3','-I','-c',fileOp,'read',inside(path)],1000))),
      pause:()=>this.#serialize(row,async()=>{
        if(!active())throw denial();
        await this.#ok(['pause',row.container]);
        if(!active())throw denial();
        row.state='paused';
      }),
      destroy:async()=>{
        if(row.generation!==version)throw denial();
        await this.#drop(row);
      },
    });
  }
}


/** Optional local Docker transport. It contacts the local Unix daemon only; no credentials are inherited. */
async function localDockerTransport(executable:string):Promise<DockerTransport>{
  if(process.platform!=='linux'||!isAbsolute(executable)||/[\x00-\x1f\x7f]/.test(executable)||await realpath(executable)!==executable)
    throw denial();
  const initial=await lstat(executable,{bigint:true});
  if(!initial.isFile()||(initial.mode&0o022n)!==0n||(initial.mode&0o111n)===0n)throw denial();
  return async(args,{timeoutMs,stdin})=>{
    if(!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>5000||(stdin&&stdin.byteLength>maxFile))throw denial();
    const current=await lstat(executable,{bigint:true});
    if(current.dev!==initial.dev||current.ino!==initial.ino||current.ctimeNs!==initial.ctimeNs||await realpath(executable)!==executable)
      throw denial();
    return new Promise<Exit>((resolve,reject)=>{
      const child=spawn(executable,['--host','unix:///var/run/docker.sock',...args],
        {env:{},shell:false,stdio:['pipe','pipe','pipe']});
      const stdout:Buffer[]=[],stderr:Buffer[]=[];
      let out=0,err=0,failed=false,settled=false;
      const timer=setTimeout(()=>stop(),timeoutMs);
      const stop=()=>{failed=true;child.kill('SIGKILL');};
      const finish=(code:number|null)=>{
        if(settled)return;
        settled=true;clearTimeout(timer);
        if(failed||code===null)reject(denial());
        else resolve({code,stdout:Buffer.concat(stdout,out),stderr:Buffer.concat(stderr,err)});
      };
      child.stdout.on('data',(chunk:Buffer)=>{
        if(failed)return;
        if((out+=chunk.byteLength)>maxFile){stop();return;}
        stdout.push(chunk);
      });
      child.stderr.on('data',(chunk:Buffer)=>{
        if(failed)return;
        if((err+=chunk.byteLength)>maxFile){stop();return;}
        stderr.push(chunk);
      });
      child.on('error',()=>{failed=true;finish(null);});
      child.on('close',finish);
      child.stdin.on('error',()=>{/* An early exit is still reported by close. */});
      child.stdin.end(stdin);
    });
  };
}


export async function createLocalDockerSandbox(config:Config,executable:string){
  return new LocalDockerSandbox(config,await localDockerTransport(executable));
}
