// Exercises only the declared synthetic contract; never accepts an actual IM webhook.
import {readFileSync,writeFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
const denied=fn=>{try{fn();}catch(error){return error.code==='ERR_ACCESS_DENIED';}return false;};
export default {apiVersion:1,id:'synthetic-channel',setup(c){
  let calls=0;
  c.registerChannel('inbound',{async receive(request){
    if(++calls!==1||request.method!=='POST'||request.url!=='https://rundo.invalid/channel-preflight'||
       [...request.headers.keys()].join(',')!=='content-type'||Object.keys(process.env).length||
       !denied(()=>writeFileSync('/tmp/rundo-channel-test','x'))||!denied(()=>readFileSync('/etc/passwd'))||
       !denied(()=>spawnSync('/bin/true')))throw Error('synthetic input refused');
    const {provider,principal,event}=await request.json();
    if(provider!=='synthetic-channel:inbound')return;
    console.log('SYNTHETIC DIAGNOSTIC THAT MUST NOT ESCAPE');
    return {principal,event};
  }});
  c.registerChannel('wrong-scope',{async receive(request){
    const {principal,event}=await request.json();
    if(principal.tenant==='synthetic-2-tenant')return {principal:{...principal,tenant:'synthetic-other-tenant'},event};
    if(principal.tenant==='synthetic-3-tenant')return {principal,event:{...event,channel:'web'}};
    return {principal,event:{...event,installation:'synthetic-other-installation'}};
  }});
  c.registerChannel('declined',{async receive(){return undefined;}});
  c.registerChannel('interrupted',{async receive(){process.exit(0);}});
}};
