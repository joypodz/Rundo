import type {Readable,Writable} from 'node:stream';

const maxFrame=64*1024,maxInflight=16;
type Pending={resolve:(value:unknown)=>void;reject:(error:Error)=>void;timer:ReturnType<typeof setTimeout>;onResponse?:((value:unknown)=>void)};
const record=(value:unknown):value is Record<string,unknown>=>typeof value==='object'&&value!==null&&!Array.isArray(value);

/** Retains a protocol error code without echoing the remote message or data. */
export class JsonLineRpcRemoteError extends Error {
  readonly code:number;
  constructor(code:number){super('模拟 RPC 返回错误');this.code=code;}
}

export class JsonLineRpc {
  private readonly input:Readable;
  private readonly output:Writable;
  private readonly wire:'jsonrpc'|'codex-app-server';
  private readonly receiveNotification:((method:string,params:unknown)=>void)|undefined;
  private readonly line=Buffer.alloc(maxFrame);
  private readonly pending=new Map<number,Pending>();
  private used=0;
  private order=0;
  private closed=false;

  constructor(input:Readable,output:Writable,wire:'jsonrpc'|'codex-app-server'='jsonrpc',
    receiveNotification?:(method:string,params:unknown)=>void){
    this.input=input;this.output=output;this.wire=wire;this.receiveNotification=receiveNotification;
    input.on('data',this.onData);
    input.once('end',this.onEnd);
    input.once('close',this.onEnd);
    input.on('error',this.onEnd);
    output.on('error',this.onEnd);
    output.once('close',this.onEnd);
  }
  private readonly onEnd=()=>this.close();
  private readonly onData=(chunk:Buffer)=>{
    try{
      if(!Buffer.isBuffer(chunk))throw Error('invalid stream');
      let offset=0;
      while(offset<chunk.length&&!this.closed){
        const newline=chunk.indexOf(10,offset);
        const end=newline<0?chunk.length:newline;
        if(this.used+end-offset>maxFrame)throw Error('oversized frame');
        this.used+=chunk.copy(this.line,this.used,offset,end);
        if(newline<0)return;
        const line=new TextDecoder('utf-8',{fatal:true}).decode(this.line.subarray(0,this.used));
        this.used=0;offset=end+1;
        this.handle(JSON.parse(line) as unknown);
      }
    }catch{this.close();}
  };
  private handle(value:unknown){
    if(!record(value)||(this.wire==='jsonrpc'?value.jsonrpc!=='2.0':Object.hasOwn(value,'jsonrpc')))throw Error('invalid frame');
    if(Object.hasOwn(value,'method')){
      // No reverse RPC handler exists: fail closed instead of granting permissions or running tools.
      if(Object.hasOwn(value,'id')||typeof value.method!=='string'||Object.hasOwn(value,'result')||Object.hasOwn(value,'error'))
        throw Error('reverse requests not supported');
      this.receiveNotification?.(value.method,value.params);
      return;
    }
    const id=value.id,success=Object.hasOwn(value,'result'),error=Object.hasOwn(value,'error');
    if(typeof id!=='number'||!Number.isSafeInteger(id)||id<1||id>this.order||success===error)throw Error('invalid reply');
    const remote=value.error;
    if(error&&(!record(remote)||typeof remote.code!=='number'||!Number.isSafeInteger(remote.code)||typeof remote.message!=='string'))
      throw Error('invalid error reply');
    const pending=this.pending.get(id);
    if(!pending)return; // A late response after timeout cannot settle a newer request.
    this.pending.delete(id);clearTimeout(pending.timer);
    if(success){
      // Commit ordered state at frame receipt, before dispatching the next notification in this chunk.
      try{pending.onResponse?.(value.result);pending.resolve(value.result);}
      catch{pending.reject(Error('模拟 RPC 响应未通过会话校验'));}
    }else pending.reject(new JsonLineRpcRemoteError((remote as {code:number}).code));
  }
  invoke(method:string,params:Record<string,unknown>,timeoutMs=5000,onResponse?:((value:unknown)=>void)):Promise<unknown>{
    if(this.closed)return Promise.reject(Error('模拟 RPC 已关闭'));
    if(this.pending.size>=maxInflight||this.output.writableNeedDrain)return Promise.reject(Error('模拟 RPC 队列已满'));
    if(!/^[a-z][A-Za-z0-9_./-]{0,95}$/.test(method)||!record(params)||
      !Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>30_000)return Promise.reject(Error('模拟 RPC 请求无效'));
    let bytes:Buffer;
    const id=this.order+1;
    try{bytes=this.encode({id,method,params});}
    catch{return Promise.reject(Error('模拟 RPC 参数不可编码'));}
    if(bytes.length>maxFrame+1)return Promise.reject(Error('模拟 RPC 请求过大'));
    this.order=id;
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{
        this.pending.delete(id);reject(Error('模拟 RPC 等待超时'));
      },timeoutMs);
      this.pending.set(id,{resolve,reject,timer,onResponse});
      try{this.output.write(bytes,error=>{if(error)this.close();});}catch{this.close();}
    });
  }
  private encode(body:Record<string,unknown>){
    const frame=this.wire==='jsonrpc'?{jsonrpc:'2.0',...body}:body;
    return Buffer.from(JSON.stringify(frame)+'\n','utf8');
  }
  notify(method:string,params:Record<string,unknown>){
    if(this.closed||this.output.writableNeedDrain||!/^[a-z][A-Za-z0-9_./-]{0,95}$/.test(method)||!record(params))
      return Promise.reject(Error('模拟 RPC 通知无效'));
    let bytes:Buffer;
    try{bytes=this.encode({method,params});}
    catch{return Promise.reject(Error('模拟 RPC 参数不可编码'));}
    if(bytes.length>maxFrame+1)return Promise.reject(Error('模拟 RPC 通知过大'));
    return new Promise<void>((resolve,reject)=>{
      const timer=setTimeout(()=>{this.close();reject(Error('模拟 RPC 通知发送超时'));},3000);
      const sent=(error?:Error|null)=>{
        clearTimeout(timer);
        if(error){this.close();reject(Error('模拟 RPC 通知未发送'));}else resolve();
      };
      try{this.output.write(bytes,sent);}catch{sent(Error());}
    });
  }
  isOpen(){return !this.closed&&!this.input.destroyed&&!this.output.destroyed;}
  close(){
    if(this.closed)return;
    this.closed=true;
    this.input.off('data',this.onData);
    for(const value of this.pending.values()){
      clearTimeout(value.timer);value.reject(Error('模拟 RPC 已关闭'));
    }
    this.pending.clear();
    this.input.destroy();this.output.destroy();
  }
}
