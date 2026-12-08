'use strict';
const http=require('node:http');
const {setTimeout:pause}=require('node:timers/promises');

const taskId=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const states=new Set(['queued','submitting','running','cancel_requested','succeeded','failed','cancelled']);
const approvals=new Set(['pending','approved','rejected','expired','withdrawn']);
const terminal=new Set(['succeeded','failed','cancelled']);
const maxRows=256,maxBytes=64*1024,maxFrame=1024;
class ProtocolError extends Error {}

function parseFrame(frame,prior){
  if(frame.length>maxFrame)throw new ProtocolError('Local task frame exceeds its limit');
  const lines=frame.split('\n');
  try{
    if(lines.length===2&&lines[0]==='event: terminal'&&lines[1].startsWith('data: ')){
      const {state}=JSON.parse(lines[1].slice(6));
      if(terminal.has(state))return {terminal:state};
    }
    if(lines.length===3&&lines[0]==='id: '+(prior+1)&&lines[1]==='event: task'&&lines[2].startsWith('data: ')){
      const {seq,kind,state}=JSON.parse(lines[2].slice(6));
      if(seq===prior+1&&(kind==='approval'?approvals.has(state):(kind==='state'||kind==='snapshot')&&states.has(state))){
        // Only the existing state projection crosses the native editor UI boundary.
        return {seq,kind,state};
      }
    }
  }catch{/* no remote payload in errors */}
  throw new ProtocolError('Invalid or discontinuous local task frame');
}

async function readWindow(id,token,port,after,signal,consume,currentState){
  const res=await new Promise((resolve,reject)=>{
    const req=http.get({hostname:'127.0.0.1',port,path:'/v1/tasks/'+id+'/events?cadence=live&after='+after,
      signal,headers:{authorization:'Bearer '+token,'accept':'text/event-stream'}},resolve);
    req.on('error',reject);
  });
  try{
    if(res.statusCode!==200||!/^text\/event-stream(?:\s*;|$)/i.test(res.headers['content-type']??''))
      throw new ProtocolError('Local task stream unavailable');
    const decode=new TextDecoder('utf-8',{fatal:true});
    let input='',bytes=0,cursor=after;
    for await(const chunk of res){
      bytes+=chunk.length;
      if(bytes>maxBytes)throw new ProtocolError('Local task stream exceeds its limit');
      try{input+=decode.decode(chunk,{stream:true});}catch{throw new ProtocolError('Invalid local task stream encoding');}
      for(let end;(end=input.indexOf('\n\n'))!==-1;){
        signal.throwIfAborted();
        const row=parseFrame(input.slice(0,end),cursor);
        input=input.slice(end+2);
        if(row.terminal){
          if(currentState()!==row.terminal)throw new ProtocolError('Local task stream ended without its terminal state');
          return 'terminal';
        }
        cursor=row.seq;
        if(!consume(row))return 'limit';
      }
      if(input.length>maxFrame)throw new ProtocolError('Local task frame exceeds its limit');
    }
    // A connection may end mid-frame. The caller resumes only from the last complete row.
    return 'resume';
  }finally{res.destroy();}
}

async function followTask(id,token,{signal,port=8787,onRow}){
  if(typeof id!=='string'||!taskId.test(id)||typeof token!=='string'||!/^[0-9a-f]{64}$/.test(token)||
    !Number.isInteger(port)||port<1||port>65535)throw new ProtocolError('Invalid local task stream settings');
  let cursor=0,lastState;
  for(let attempt=0;attempt<3;attempt++){
    signal.throwIfAborted();
    const window=AbortSignal.any([signal,AbortSignal.timeout(12_000)]);
    try{
      const result=await readWindow(id,token,port,cursor,window,row=>{
        cursor=row.seq;
        if(row.kind!=='approval')lastState=row.state;
        onRow(row);
        return cursor<maxRows;
      },()=>lastState);
      if(result!=='resume')return {result,cursor};
    }catch(error){
      signal.throwIfAborted();
      if(error instanceof ProtocolError||!(/^(?:ECONNRESET|ECONNREFUSED|ABORT_ERR|ETIMEDOUT|EPIPE)$/.test(error?.code??'')))throw error;
    }
    if(attempt<2)await pause(125*(attempt+1),undefined,{signal});
  }
  return {result:'limit',cursor};
}

module.exports={followTask};
