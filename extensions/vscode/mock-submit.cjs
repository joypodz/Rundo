'use strict';
const http=require('node:http');
const idPattern=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const states=new Set(['queued','submitting','running','cancel_requested','succeeded','failed','cancelled']);

function submitMockTask(text,requestId,token,port=8787,signal){
  if(typeof text!=='string'||!text.trim()||text.length>12000||Buffer.from(text,'utf8').toString('utf8')!==text||Buffer.byteLength(text)>48000||
    !idPattern.test(requestId)||typeof token!=='string'||!/^[0-9a-f]{64}$/.test(token)||
    !Number.isInteger(port)||port<1||port>65535)return Promise.reject(Error('Invalid local Mock input'));
  const body=JSON.stringify({channel:'vscode',installation:'preview',thread:'vscode-console',messageId:requestId,text});
  const timeout=AbortSignal.timeout(3500);
  return new Promise((resolve,reject)=>{
    // No workbench/workspace URLs or auth settings can override the loopback address.
    const req=http.request({hostname:'127.0.0.1',port,path:'/v1/tasks',method:'POST',
      signal:signal?AbortSignal.any([signal,timeout]):timeout,
      headers:{authorization:'Bearer '+token,'content-type':'application/json','content-length':Buffer.byteLength(body)}},
      async response=>{
        try{
          if(response.statusCode!==200&&response.statusCode!==201)throw Error('Local Mock admission refused');
          let size=0;const parts=[];
          for await(const chunk of response){
            size+=chunk.length;
            if(size>65536)throw Error('Local Mock response too large');
            parts.push(chunk);
          }
          const data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(parts)));
          if(!data.task||!idPattern.test(data.task.id)||!states.has(data.task.state)||
            typeof data.duplicate!=='boolean')throw Error('Invalid local Mock response');
          resolve({id:data.task.id,state:data.task.state,duplicate:data.duplicate});
        }catch{reject(Error('Local Mock admission not confirmed'));}
        finally{response.destroy();}
      });
    req.on('error',()=>reject(Error('Local Mock admission not confirmed')));
    req.end(body);
  });
}
module.exports={submitMockTask};
