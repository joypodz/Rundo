// This file runs only from its fixed read-only mount. It is not a second local plugin entry point.
import {Console} from 'node:console';
import {isDeepStrictEqual} from 'node:util';
import type {Inbound,Principal} from '@rundo/protocol/ingress-contract';

if(import.meta.url!=='file:///rundo/preflight.mts'||process.execPath!=='/rundo/node'||
   !process.permission||process.permission.has('fs.write')||process.permission.has('child'))process.exit(1);
delete process.env.PWD; // bwrap sets only the isolated working directory after --clearenv.
const sdkPath='file:///rundo/sdk.mts';
const {registerRundoPlugins}:typeof import('@rundo/sdk')=await import(sdkPath);
const chunks:Buffer[]=[];let size=0;
for await(const chunk of process.stdin){
  if(!Buffer.isBuffer(chunk)||(size+=chunk.length)>185_000)process.exit(1);
  chunks.push(chunk);
}
const {source,pluginId,provider,nonce,principal,event}=JSON.parse(Buffer.concat(chunks,size).toString('utf8')) as
  {source:string;pluginId:string;provider:string;nonce:string;principal:Principal;event:Inbound};
const send=process.stdout.write.bind(process.stdout);
globalThis.console=new Console(process.stderr); // Discard plugin diagnostics; raw stdout is a bounded private pipe.
let verdict:'pass'|'mismatch'|'refused'='refused';
try{
  const {default:plugin}=await import('data:text/javascript;base64,'+source);
  const registry=await registerRundoPlugins([{id:pluginId,plugin}]);
  const channel=registry.get('channel',provider);
  if(channel){
    const envelope={principal,event};
    const request=new Request('https://rundo.invalid/channel-preflight',{method:'POST',
      headers:{'content-type':'application/json'},body:JSON.stringify({provider,...envelope})});
    const result=await channel.receive(request); // Never retry; no auth, task or IM delivery path.
    if(result!==undefined)verdict=isDeepStrictEqual(result,envelope)?'pass':'mismatch';
  }
}catch{ /* No exception text or provider data crosses the CLI boundary. */ }
send(JSON.stringify({nonce,verdict}));
