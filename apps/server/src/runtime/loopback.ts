import type {WorkerWakeBus} from '@rundo/core';
import {getRequestListener} from '@hono/node-server';
import {once} from 'node:events';
import {createServer} from 'node:http';
import type {createRuntimeApp} from './app.ts';

type Runtime=Pick<ReturnType<typeof createRuntimeApp>,'app'|'pump'|'close'>&{startChannels?:()=>void;bindLoopback?:(origin:string)=>void};
const loopback='127.0.0.1';
const pollMs=250;

/** The local listener is explicit and never binds wildcard or non-loopback addresses. */
export async function listenRuntimeLoopback(runtime:Runtime,port=0,onFault?:(code:'runtime-tick')=>void,bus?:WorkerWakeBus){
  if(!Number.isSafeInteger(port)||port<0||port>65535)throw Error('无效的本地端口');
  const listener=getRequestListener(runtime.app.fetch);
  let authority='';
  const server=createServer({requestTimeout:15_000,headersTimeout:5_000,maxHeaderSize:8_192},(req,res)=>{
    // Use the bound address, not forwarded metadata or arbitrary Host from a local web origin.
    if(req.headers.host!==authority||!req.url?.startsWith('/')||req.url.startsWith('//')){
      res.writeHead(421,{'content-type':'application/json','cache-control':'no-store'});
      res.end('{"error":"本地运行端地址不匹配"}');
      return;
    }
    listener(req,res);
  });
  server.maxConnections=32;
  try{
    const ready=once(server,'listening');
    server.listen({host:loopback,port,exclusive:true});
    await ready;
    const address=server.address();
    if(typeof address!=='object'||!address||address.address!==loopback)throw Error('本地运行端地址未确认');
    authority=loopback+':'+address.port;
    runtime.bindLoopback?.('http://'+authority);
  }catch(error){
    if(server.listening)await new Promise<void>((resolve)=>server.close(()=>resolve()));
    await runtime.close();
    throw error;
  }
  let ending:Promise<void>|undefined;
  let timer:ReturnType<typeof setTimeout>|undefined;
  let pumping=false,requested=false;
  function fault(){
    try{onFault?.('runtime-tick');}catch{/* Diagnostics cannot stop future polls. */}
  }
  async function tick(){
    if(ending||pumping)return;
    pumping=true;requested=false;
    // A continuous listener can revisit pending receipts. One-shot callers of
    // pump() still wait for complete observations before they close their store.
    try{await runtime.pump({onDeferredFault:fault});}catch{fault();}
    pumping=false;
    if(!ending)timer=setTimeout(tick,requested?25:pollMs);
  }
  function wake(){
    if(ending||requested)return;
    requested=true;
    // Dispatch newly committed work on the next turn. Hints received while
    // pumping still share the cooldown in tick().
    if(!pumping){clearTimeout(timer);timer=setTimeout(tick,0);}
  }
  let unsubscribe:(()=>void)|undefined;
  function close(){
    if(ending)return ending;
    unsubscribe?.();
    clearTimeout(timer);
    // Stop accepting requests before closing every open stream; clients must explicitly reconnect.
    ending=new Promise<void>((resolve,reject)=>{
      server.close(error=>error?reject(error):resolve());
      server.closeAllConnections();
    }).finally(()=>runtime.close());
    return ending;
  }
  try{unsubscribe=bus?.subscribe(wake);}
  catch(error){await close();throw error;}
  timer=setTimeout(tick,0);
  runtime.startChannels?.();
  return Object.freeze({url:'http://'+authority,close,wake});
}
