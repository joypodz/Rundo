import {createWriteStream} from 'node:fs';
import {loadRundoPlugins} from '@rundo/sdk/node';
import type {Driver} from '@rundo/agent-drivers';
import {brokerError,capabilities,encode,frames,maxPending,request,result,type Operation} from './hosted-driver-wire.ts';

// The anonymous descriptor is the framed reply pipe. Plugin stdout/stderr are never
// parsed or forwarded, and stdin is reserved for the parent's bounded call frames.
if(process.send===undefined)throw brokerError();
const output=createWriteStream('',{fd:3,autoClose:false});
const quit=()=>process.exit(1);
output.on('error',quit);process.once('disconnect',quit);
let nonce:string|undefined,next=1,active=0,driver:Driver|undefined;
async function invoke(call:Operation):Promise<unknown>{
  if(call.op==='init'){
    const pluginId=call.driver.split(':')[0]!;
    const registry=await loadRundoPlugins({RUNDO_PLUGINS_DIR:call.directory},{pluginId,sha256:call.sha256});
    const chosen=registry.get('driver',call.driver);
    if(!chosen)throw brokerError();
    const caps=capabilities.parse(chosen.capabilities);
    driver=chosen;return caps;
  }
  if(!driver)throw brokerError();
  switch(call.op){
    case 'start':return driver.start(Object.freeze(call.request),Object.freeze(call.principal));
    case 'status':return driver.getStatus(call.externalId);
    case 'lookup':if(!driver.capabilities.recoveryLookup||!driver.lookup)throw brokerError();
      return (await driver.lookup(call.key))??null;
    case 'cancel':if(!driver.capabilities.cancellation||!driver.requestCancel)throw brokerError();
      await driver.requestCancel(call.externalId,call.key);return null;
  }
}
frames(process.stdin,value=>{
  const frame=request.parse(value);
  if(frame.seq!==next++||active>=maxPending||
     (nonce===undefined?frame.operation.op!=='init':(frame.nonce!==nonce||frame.operation.op==='init'||!driver)))throw brokerError();
  nonce=frame.nonce;active++;
  const head={v:1,seq:frame.seq,nonce};
  void (async()=>{
    try{
      const answer=result(frame.operation.op,await invoke(frame.operation));
      output.write(encode({...head,ok:true,value:answer}));
    }catch{output.write(encode({...head,ok:false}));}
    finally{active--;}
  })().catch(quit);
},quit);
