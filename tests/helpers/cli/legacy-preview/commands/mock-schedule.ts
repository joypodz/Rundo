import {MockScheduleReply,MockScheduleRequest} from '../../../../../packages/protocol/src/preview.ts';
import {readLoopbackJson} from '../loopback-json.ts';

const usage='用法：schedule mock list | schedule mock stop <id> | schedule mock add <request-id> <间隔秒> <次数> -- <任务>';
const number=(raw:string|undefined)=>raw&&/^[1-9][0-9]{0,5}$/.test(raw)?Number(raw):undefined;
export async function mockScheduleCommand(args:string[],port:number,token:()=>Promise<string>){
  const [mode,op,...tail]=args;
  if(mode!=='mock')throw Error(usage);
  let path='/v1/mock/schedules',method='POST',body:string|undefined;
  if(op==='list'&&tail.length===0)method='GET';
  else if(op==='stop'&&tail.length===1&&MockScheduleRequest.shape.requestId.safeParse(tail[0]).success)
    path+='/'+tail[0]+'/stop';
  else if(op==='add'&&tail.length>=5&&tail[3]==='--'){
    const input=MockScheduleRequest.safeParse({requestId:tail[0],intervalSeconds:number(tail[1]),
      maxRuns:number(tail[2]),mode:'readonly',prompt:tail.slice(4).join(' ')});
    if(!input.success)throw Error(usage);
    body=JSON.stringify(input.data);
  }else throw Error(usage);
  const authorization='Bearer '+await token();
  let response:Response;
  try{
    response=await fetch('http://127.0.0.1:'+port+path,{
      method,body,headers:{authorization,'content-type':'application/json'},
      signal:AbortSignal.timeout(3000),redirect:'error',
    });
  }catch{throw Error('无法连接本地模拟定时任务入口。');}
  if(!response.ok){
    await response.body?.cancel().catch(()=>{});
    throw Error(response.status===409?'定时请求冲突或已达上限。':'模拟定时任务未启用、不存在或未授权。');
  }
  try{return MockScheduleReply[op!].parse(await readLoopbackJson(response,8192));}
  catch{throw Error('本地模拟定时任务响应无效。');}
}
