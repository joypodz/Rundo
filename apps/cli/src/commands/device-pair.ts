import {constants} from 'node:fs';
import {lstat,open,realpath,unlink} from 'node:fs/promises';
import {dirname,isAbsolute,normalize} from 'node:path';
import {stdin,stdout} from 'node:process';
import {createInterface} from 'node:readline/promises';
import {parseRelayConfig} from '../daemon/device-relay-command.ts';

const fail=()=>Error('设备配对未确认');
const node=/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/;
const hex=/^[a-f0-9]{64}$/;
const id=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
type Review=Readonly<{nodeId:string;code:string;fingerprint:string}>;
type PairIO=Readonly<{review:(review:Review,signal:AbortSignal)=>Promise<void>;request?:typeof fetch;signal?:AbortSignal}>;
function asRecord(value:unknown):Record<string,unknown>{
  if(!value||typeof value!=='object'||Array.isArray(value))throw fail();
  return value as Record<string,unknown>;
}

export async function devicePair(origin:string,nodeId:string,io:PairIO){
  const url=new URL(origin);
  if(origin.length>512||url.origin!==origin||url.protocol!=='https:'||!node.test(nodeId))throw fail();
  const request=io.request??fetch;
  const stop=AbortSignal.any([AbortSignal.timeout(120_000),...(io.signal?[io.signal]:[])]);
  async function send(action:'start'|'redeem',body:object){
    stop.throwIfAborted();
    const response=await request(origin+'/api/device-pairing/'+action,{
      method:'POST',redirect:'error',cache:'no-store',credentials:'omit',
      headers:{'content-type':'application/json'},body:JSON.stringify(body),
      signal:AbortSignal.any([stop,AbortSignal.timeout(5000)]),
    });
    const read=response.body?.getReader();
    if(!read)throw fail();
    try{
      if(response.status!==201||!/^application\/json(?:;|$)/i.test(response.headers.get('content-type')??''))throw fail();
      const decoder=new TextDecoder('utf-8',{fatal:true});
      let bytes=0,text='';
      for(;;){
        const {done,value}=await read.read();
        if(done)break;
        bytes+=value.length;if(bytes>2048)throw fail();
        text+=decoder.decode(value,{stream:true});
      }
      return asRecord(JSON.parse(text+decoder.decode()));
    }finally{void read.cancel().catch(()=>{});}
  }
  const offer=await send('start',{nodeId}),{id:challenge,code,fingerprint,secret}=offer;
  if(Object.keys(offer).length!==6||offer.nodeId!==nodeId||!Number.isSafeInteger(offer.expiresAt)||
    typeof challenge!=='string'||!id.test(challenge)||typeof code!=='string'||!/^\d{6}$/.test(code)||
    typeof fingerprint!=='string'||!/^[0-9a-f]{12}$/.test(fingerprint)||typeof secret!=='string'||!hex.test(secret))throw fail();
  // Never pass the challenge proof to the user interface or send it again without explicit confirmation.
  await io.review(Object.freeze({nodeId,code,fingerprint}),stop);
  const grant=await send('redeem',{id:challenge,secret});
  if(Object.keys(grant).length!==4||grant.nodeId!==nodeId||typeof grant.leaseId!=='string'||!id.test(grant.leaseId)||
    typeof grant.token!=='string'||!hex.test(grant.token)||grant.token===secret||!Number.isSafeInteger(grant.expiresAt))throw fail();
  return {nodeId,leaseId:grant.leaseId,token:grant.token,expiresAt:grant.expiresAt as number};
}

async function privateParent(path:string,uid:number){
  if(!isAbsolute(path)||normalize(path)!==path)throw fail();
  const parent=dirname(path),info=await lstat(parent);
  if(!info.isDirectory()||info.uid!==uid||(info.mode&0o077)!==0||await realpath(parent)!==parent)throw fail();
}

export async function devicePairCommand(args:readonly string[]){
  const [sub,origin,nodeId,template,output]=args,uid=process.getuid?.();
  if(args.length!==5||sub!=='pair'||origin===undefined||nodeId===undefined||template===undefined||
    output===undefined||uid===undefined||!stdin.isTTY||!stdout.isTTY||template===output)throw fail();
  await privateParent(template,uid);
  await privateParent(output,uid);
  try{await lstat(output);throw fail();}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
  const source=await open(template,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  let local;
  try{
    const info=await source.stat();
    if(!info.isFile()||info.uid!==uid||info.nlink!==1||(info.mode&0o077)!==0||info.size<1||info.size>16_384)throw fail();
    const bytes=Buffer.alloc(16_385);
    const {bytesRead}=await source.read(bytes,0,bytes.length,0);
    if(bytesRead!==info.size)throw fail();
    const body=asRecord(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,bytesRead))));
    if(Object.keys(body).length!==2)throw fail();
    local=parseRelayConfig({origin,nodeId,leaseId:'template',token:'0'.repeat(64),port:body.port,
      bindings:body.bindings,lastCommand:0,lastEvent:0});
  }finally{await source.close();}
  const tty=createInterface({input:stdin,output:stdout});
  let grant;
  try{
    grant=await devicePair(origin,nodeId,{async review(value,signal){
      stdout.write('服务端 '+origin+'\n设备 '+value.nodeId+'，指纹 '+value.fingerprint+'，六位码 '+value.code+'\n');
      const answer=await tty.question('在 Web 工作台核对并确认后，输入 yes 领取；输入其他内容退出：',{signal});
      if(answer.trim()!=='yes')throw fail();
    }});
  }finally{tty.close();}
  await privateParent(output,uid);
  const target=await open(output,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
  let saved=false;
  try{
    const config=parseRelayConfig({...local,leaseId:grant.leaseId,token:grant.token});
    await target.writeFile(JSON.stringify(config)+'\n');
    await target.sync();saved=true;
  }finally{
    await target.close();
    if(!saved)await unlink(output).catch(()=>{});
  }
  return {paired:true,nodeId,leaseId:grant.leaseId,expiresAt:grant.expiresAt};
}
