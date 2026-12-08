import {MockTransportEvent} from '../../../packages/protocol/src/preview.ts';

const maxBytes=64*1024,maxPending=16*1024,maxEvents=64;
const bad=()=>new Error('模拟执行状态流格式无效');

/** Narrow mock SSE subset: only complete, contiguous state frames for the requested run. */
export async function* readMockEvents(response:Response,externalId:string,after:number){
  const reader=response.body?.getReader();
  if(!reader)throw bad();
  const decoder=new TextDecoder('utf-8',{fatal:true});
  let total=0,buffer='',cursor=after,events=0;
  try{
    if(response.status!==200||!/^(?:text\/event-stream)(?:;|$)/i.test(response.headers.get('Content-Type')??''))throw bad();
    for(;;){
      const {done,value}=await reader.read();
      if(done){if((buffer+decoder.decode()).length>0)throw bad();return;}
      total+=value.byteLength;
      if(total>maxBytes)throw bad();
      buffer+=decoder.decode(value,{stream:true});
      let match:RegExpExecArray|null;
      while((match=/\r?\n\r?\n/.exec(buffer))){
        if(match.index>maxPending||++events>maxEvents)throw bad();
        const rows=buffer.slice(0,match.index).split(/\r?\n/);
        buffer=buffer.slice(match.index+match[0].length);
        if(rows.length!==3||rows[0]!=='id: '+(cursor+1)||rows[1]!=='event: status'||!rows[2].startsWith('data: '))throw bad();
        const frame=MockTransportEvent.parse(JSON.parse(rows[2].slice(6)));
        if(frame.externalId!==externalId||frame.seq!==cursor+1)throw bad();
        cursor=frame.seq;
        yield {seq:frame.seq,state:frame.state};
        if(frame.state!=='running')return;
      }
      if(buffer.length>maxPending)throw bad();
    }
  }catch{throw bad();}
  finally{await reader.cancel().catch(()=>{});}
}
