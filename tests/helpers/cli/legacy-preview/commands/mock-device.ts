import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import WebSocket from 'ws';
import {mockDeviceTlsPort,readMockTlsPem} from '../../../../../packages/protocol/src/local-preview.ts';
import {MockDeviceBatchMax,MockDeviceReply,MockDeviceRequest} from '../../../../../packages/protocol/src/preview.ts';
import {watchMockDevice} from './mock-device-worker.ts';

type Link={exchange:(message:MockDeviceRequest)=>Promise<unknown>;close:()=>void};
type DeviceState='idle'|'busy';
export class MockDeviceProtocolError extends Error {}
const timeoutMs=2500,maxPending=64,maxAttempts=8;

class Retryable extends Error {}
const protocolError=()=>new MockDeviceProtocolError('模拟设备状态不能安全续传；未登记新租约。');

export async function flushMockDevice(nodeId:string,states:readonly DeviceState[],
  open:()=>Promise<Link>,pause:(ms:number)=>Promise<unknown>,microbatch=false){
  const version={v:1 as const,nodeId};
  const begin=MockDeviceRequest.parse({...version,op:'register',requestId:randomUUID()});
  // The finite batch is the offline buffer. Never silently drop its oldest status.
  const pending=[...states];
  if(!pending.length||pending.length>maxPending||pending.some(state=>state!=='idle'&&state!=='busy'))
    throw new MockDeviceProtocolError('模拟设备只接受 1 至 64 个 idle 或 busy 状态。');
  let leaseId:string|undefined,confirmed=0,inFlight=0;
  for(let attempt=0;attempt<maxAttempts;attempt++){
    if(attempt)await pause(Math.min(100*2**(attempt-1),2000));
    let link:Link|undefined;
    try{
      link=await open();
      const send=async(request:MockDeviceRequest)=>{
        const result=await link!.exchange(request);
        const error=MockDeviceReply.error.safeParse(result);
        if(error.success){
          if(error.data.error==='unavailable')throw new Retryable();
          if(error.data.error==='unpaired')throw new MockDeviceProtocolError('本地模拟设备需要先完成 pair mock 配对。');
          throw protocolError();
        }
        return result;
      };
      if(!leaseId){
        // A lost register reply can safely retry only the original request ID.
        const first=MockDeviceReply.register.safeParse(await send(begin));
        if(!first.success)throw protocolError();
        leaseId=first.data.leaseId;
      }else{
        const replay=MockDeviceReply.resume.safeParse(await send({...version,leaseId,op:'resume',after:confirmed}));
        if(!replay.success)throw protocolError();
        const {events,nextAfter}=replay.data;
        // The one outstanding write is atomic, whether a single status or one bounded batch.
        // Never infer success from a partial batch, a foreign prefix, or an unrequested extra event.
        if(nextAfter!==confirmed+events.length||events.length!==0&&events.length!==inFlight||nextAfter>pending.length||
          events.some(({seq,state},index)=>seq!==confirmed+index+1||state!==pending[confirmed+index]))
          throw protocolError();
        confirmed=nextAfter;inFlight=0;
      }
      while(confirmed<pending.length){
        if(microbatch)await pause(50);
        const entries=pending.slice(confirmed,confirmed+(microbatch?MockDeviceBatchMax:1))
          .map((state,index)=>({seq:confirmed+index+1,state}));
        inFlight=entries.length;
        const write:MockDeviceRequest=microbatch?{...version,leaseId,op:'status_batch',entries}:
          {...version,leaseId,op:'status',...entries[0]!};
        const ack=MockDeviceReply.status.safeParse(await send(write));
        const last=entries.at(-1)!.seq;
        if(!ack.success||ack.data.ack!==last)throw protocolError();
        confirmed=last;inFlight=0;
      }
      return {nodeId,acknowledged:confirmed,mockOnly:true};
    }catch(error){
      if(error instanceof MockDeviceProtocolError)throw error;
      if(attempt===maxAttempts-1)throw new MockDeviceProtocolError('模拟设备连接中断；未确认状态没有当作成功。');
    }finally{link?.close();}
  }
  throw new Error('模拟设备未完成');
}

async function localLink(port:number,token:string,deadline:AbortSignal,ca?:Buffer):Promise<Link>{
  const signal=()=>AbortSignal.any([deadline,AbortSignal.timeout(timeoutMs)]);
  deadline.throwIfAborted();
  const ws=new WebSocket((ca?'wss':'ws')+'://127.0.0.1:'+port+'/v1/mock/devices/ws',{
    ...(ca?{ca,rejectUnauthorized:true,minVersion:'TLSv1.2' as const}:{}),
    headers:{authorization:'Bearer '+token},handshakeTimeout:timeoutMs,followRedirects:false,
    perMessageDeflate:false,maxPayload:16*1024,
  });
  // A disconnect may occur between two requests. Never report dependency errors
  // verbatim because an HTTP handshake can contain local authentication details.
  ws.on('error',()=>{});
  let permanent=false;
  ws.once('unexpected-response',(req,res)=>{
    permanent=res.statusCode!==503;
    res.resume();req.destroy();ws.terminate();
  });
  try{await once(ws,'open',{signal:signal()});}
  catch(error){
    ws.terminate();
    if(ca&&error instanceof Error&&'code' in error&&/CERT|CERTIFICATE|ISSUER|VERIFY|SELF_SIGNED/.test(String(error.code)))
      throw new MockDeviceProtocolError('Mock WSS 的证书信任或身份验证失败；未尝试明文连接。');
    if(permanent)throw new MockDeviceProtocolError('本地模拟设备入口不可用或未授权。');
    throw new Retryable();
  }
  return {
    async exchange(message){
      const timer=signal();
      if(ws.readyState!==WebSocket.OPEN)throw new Retryable();
      const done=new AbortController();
      const wait={signal:AbortSignal.any([timer,done.signal])};
      try{
        const response=Promise.race([
          once(ws,'message',wait),
          once(ws,'close',wait).then(()=>{throw new Retryable();}),
        ]);
        const [, [bytes,binary]]=await Promise.all([
          new Promise<void>((resolve,reject)=>ws.send(JSON.stringify(message),err=>err?reject(new Retryable()):resolve())),
          response,
        ]);
        if(binary)throw protocolError();
        try{return JSON.parse(String(bytes));}catch{throw protocolError();}
      }finally{done.abort();}
    },
    close:()=>ws.terminate(),
  };
}

export async function mockDeviceCommand(args:string[],port:number,token:()=>Promise<string>){
  const [mode,nodeId,...states]=args;
  const worker=mode==='worker',microbatch=mode==='mock-batch';
  const seconds=Number(states[0]??10);
  if(!nodeId||!/^[a-z0-9][a-z0-9-]{0,62}$/.test(nodeId)||
    (worker?states.length>1||!Number.isInteger(seconds)||seconds<1||seconds>30:
      mode!=='mock'&&!microbatch||!states.length||states.length>maxPending||!states.every(v=>v==='idle'||v==='busy')))
    throw new MockDeviceProtocolError('用法：device <mock|mock-batch> <node-id> <idle|busy> [...] | device worker <node-id> [1 至 30 秒]');
  const rawPort=process.env.RUNDO_MOCK_DEVICE_TLS_PORT,file=process.env.RUNDO_MOCK_DEVICE_TLS_CA_FILE;
  let ca:Buffer|undefined,devicePort=port;
  if(rawPort!==undefined||file!==undefined){
    if(!file)throw new MockDeviceProtocolError('Mock WSS 客户端必须明确提供受信 CA 文件。');
    devicePort=mockDeviceTlsPort(rawPort,port);
    ca=await readMockTlsPem(file);
  }
  const grant=process.env.RUNDO_MOCK_DEVICE_GRANT;
  if(grant!==undefined&&(!ca||!/^rdm1\.[a-f0-9]{32}\.[a-f0-9]{64}$/.test(grant)))
    throw new MockDeviceProtocolError('Mock 设备专用凭证必须使用有效的本机 WSS 配置。');
  const secret=grant??await token();
  // Stop before the three-minute lease horizon; never re-register after expiry.
  const deadline=AbortSignal.timeout(worker?(seconds+4)*1000:170_000);
  if(worker)return watchMockDevice(nodeId,seconds,{
    open:()=>localLink(devicePort,secret,deadline,ca),pause:ms=>delay(ms,undefined,{signal:deadline}),now:()=>performance.now(),
  });
  if(!states.every((state):state is DeviceState=>state==='idle'||state==='busy'))throw protocolError();
  return flushMockDevice(nodeId,states,()=>localLink(devicePort,secret,deadline,ca),ms=>delay(ms,undefined,{signal:deadline}),microbatch);
}
