import {outputRetention} from '@rundo/protocol/execution';

type Frame=Readonly<{messageId:string;text:string}>;

/** Frames are immutable once exposed to a reader. Flush the first words at
 * once, then batch adjacent fragments of one message. Space late frames out
 * and keep a final slot for the tail, even for an unusually slow provider. */
export function visibleTextFrames(write:(frame:Frame)=>void,clock:()=>number=()=>performance.now(),truncated?:()=>void){
  let buffered:Frame|undefined,split:Frame|undefined,last=-Infinity,delivered=0,bytes=0,publishedBytes=0,cut=false;
  const {maxFrames,maxBytes}=outputRetention;
  function incomplete(){
    if(cut)return;
    cut=true;split=undefined;buffered=undefined;
    if(!truncated)throw Error('ACP 输出无法完整保留');
    truncated();
  }
  function publish(){
    if(!buffered)return;
    if(delivered>=maxFrames)return incomplete();
    const frame=buffered;
    buffered=undefined;
    write(frame);last=clock();delivered++;publishedBytes=bytes;
  }
  function flush(){
    publish();
    // The first words of the next turn deserve the same prompt flush as
    // the first turn. The byte and frame quotas still span the whole run.
    last=-Infinity;
    if(split)incomplete();
  }
  function tick(){
    if(!buffered||delivered>=maxFrames-1)return;
    const interval=delivered<20?100:delivered<80?400:1000;
    // For a single long message, reserve one frame per remaining KiB.
    // A local foreground viewer can see the unsealed suffix between writes.
    const spare=maxFrames-delivered-1>=Math.ceil((maxBytes-bytes)/1024);
    if(bytes-publishedBytes>=1024||spare&&clock()-last>=interval)publish();
  }
  function push(messageId:string,value:string){
    if(cut||!value)return;
    if(buffered&&buffered.messageId!==messageId)publish();
    if((split&&split.messageId!==messageId)||delivered>=maxFrames)return incomplete();
    let text=(split?.text??'')+value;
    split=undefined;
    // A UTF-16 pair may straddle two JSON strings of the same message.
    // Neither a lone surrogate nor NUL may cross into a text column.
    if(/[\uD800-\uDBFF]$/.test(text)){
      split={messageId,text:text.slice(-1)};
      text=text.slice(0,-1);
    }
    const invalid=text.search(/[\u0000\uD800-\uDFFF]/u);
    const valid=invalid<0?text:text.slice(0,invalid);
    const prefix=visiblePrefix(valid,maxBytes-bytes);
    if(prefix){
      buffered={messageId,text:(buffered?.text??'')+prefix};
      bytes+=Buffer.byteLength(prefix);
      tick();
    }
    if(prefix!==text){publish();incomplete();}
  }
  const preview=(after:number)=>after===delivered&&!cut?buffered?.text:undefined;
  return {pending:()=>!!buffered,push,tick,flush,preview};
}

/** Read exactly one frame at a time. Repeated quiet checks share one promise
 * handler, and a busy stream cannot starve time-based steering or flushes. */
export function updatesWithTicks<T>(read:()=>Promise<T>,clock:()=>number=()=>performance.now()){
  type FrameResult={kind:'frame';event:T}|{kind:'failed';error:unknown};
  type Next=FrameResult|{kind:'check'};
  let ready:FrameResult|undefined,pending=false,deadline=clock()+100;
  let wake:((result:Next)=>void)|undefined;
  function settle(result:FrameResult){
    pending=false;
    if(wake)wake(result);else ready=result;
  }
  return async function next(check:boolean){
    const now=clock();
    if(check&&now>=deadline){
      deadline=now+100;return {kind:'check' as const};
    }
    if(!check)deadline=now+100;
    let result:Next;
    if(ready){result=ready;ready=undefined;}
    else{
      if(!pending){
        pending=true;
        read().then(event=>settle({kind:'frame',event}),error=>settle({kind:'failed',error}));
      }
      const wait=Promise.withResolvers<Next>();
      const timer=check?setTimeout(()=>{
        deadline=clock()+100;
        wake?.({kind:'check'});
      },Math.max(1,deadline-clock())):undefined;
      wake=value=>{clearTimeout(timer);wake=undefined;wait.resolve(value);};
      result=await wait.promise;
    }
    if(result.kind==='failed')throw result.error;
    return result;
  };
}

/** Clip on a complete UTF-8 code point. Never splice a broken surrogate or
 * include a later chunk after earlier bytes have been dropped. */
export function visiblePrefix(value:string,remaining:number){
  if(remaining<=0)return '';
  if(Buffer.byteLength(value)<=remaining)return value;
  const bytes=Buffer.from(value);
  let end=remaining;
  while(end>0&&(bytes[end]!&0xc0)===0x80)end--;
  return bytes.subarray(0,end).toString('utf8');
}
