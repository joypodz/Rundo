import {addAbortSignal} from 'node:stream';
import {MockPairReply,MockPairRequest} from '@rundo/protocol';
import {readLoopbackJson} from '../loopback-json.ts';

const usage='用法：pair mock issue <node-id> | pair mock status <node-id> | pair mock revoke <node-id> | pair mock redeem <node-id> <challenge-id> --code-stdin';
const invalidCode=()=>new Error('请通过标准输入提供一行六位模拟配对码。');

async function codeFromInput(){
  if(process.stdin.isTTY)throw invalidCode();
  const stdin=addAbortSignal(AbortSignal.timeout(5_000),process.stdin);
  let input='';
  try{
    for await(const bytes of stdin){
      input+=String(bytes);
      if(input.length>8)throw invalidCode();
    }
  }catch{throw invalidCode();}
  if(!/^[0-9]{6}(?:\r?\n)?$/.test(input))throw invalidCode();
  return input.slice(0,6);
}
export async function mockPairCommand(args:string[],port:number,token:()=>Promise<string>){
  const [mode,op,nodeId,challengeId,from,...extra]=args;
  if(mode!=='mock'||extra.length||((op==='issue'||op==='status'||op==='revoke')&&args.length!==3)||
    (op==='redeem'&&(args.length!==5||from!=='--code-stdin')))throw new Error(usage);
  // Validate identifiers before reading a code or obtaining the preview token.
  const parsed=MockPairRequest.safeParse({v:1,op,nodeId,...(op==='redeem'&&{challengeId,code:'000000'})});
  if(!parsed.success)throw new Error(usage);
  const input=parsed.data.op==='redeem'?{...parsed.data,code:await codeFromInput()}:parsed.data;
  const authorization='Bearer '+await token();
  const signal=AbortSignal.timeout(3_000);
  let response:Response;
  try{
    response=await fetch('http://127.0.0.1:'+port+'/v1/mock/pair',{
      method:'POST',signal,redirect:'error',headers:{authorization,'content-type':'application/json'},
      body:JSON.stringify(input),
    });
  }catch{throw new Error('无法连接本地模拟配对入口。');}
  if(!response.ok){
    await response.body?.cancel().catch(()=>{});
    throw new Error(response.status===409?'模拟配对请求已失效、已消费或不匹配。':
      response.status===429?'模拟配对名额用尽。':'本地模拟配对入口不可用或未授权。');
  }
  try{
    const result=MockPairReply[input.op].parse(await readLoopbackJson(response,1024));
    if(result.kind==='paired'&&result.nodeId!==input.nodeId)throw Error();
    return {...result,mockOnly:true};
  }catch{throw Error('本地模拟配对响应无效。');}
}
