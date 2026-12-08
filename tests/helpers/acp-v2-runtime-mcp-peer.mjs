import {createInterface} from 'node:readline';
import {setTimeout as pause} from 'node:timers/promises';

const calls=createInterface({input:process.stdin,crlfDelay:Infinity});
const sessionId='private-fixture-session';
const send=value=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...value})+'\n');
const update=update=>send({method:'session/update',params:{sessionId,update}});
let uri,authorization,stage=0;
async function rpc(method,params,notification=false){
  const response=await fetch(uri,{method:'POST',redirect:'error',headers:{authorization,'content-type':'application/json'},
    body:JSON.stringify({jsonrpc:'2.0',...(notification?{}:{id:1}),method,params})});
  if(!response.ok)throw new Error('synthetic MCP failed');
  return notification?undefined:response.json();
}
try{
  for await(const line of calls){
    const {method,params,id}=JSON.parse(line);
    if(stage===0&&method==='initialize'){
      send({id,result:{protocolVersion:2,info:{name:'mcp-peer',version:'1'},capabilities:{session:{}}}});
    }else if(stage===1&&method==='session/new'){
      if(params.cwd!==process.cwd()||params.mcpServers.length!==1)throw new Error('wrong fixture scope');
      const descriptor=params.mcpServers[0];
      if(descriptor.type!=='http'||!/^http:\/\/127\.0\.0\.1:\d+\/v1\/runtime\/session-mcp$/.test(descriptor.url))throw new Error('nonlocal descriptor');
      uri=descriptor.url;
      authorization=descriptor.headers.find(header=>header.name==='Authorization')?.value;
      if(!/^Bearer rundo-session-[a-f0-9]{64}$/.test(authorization))throw new Error('wrong fixture capability');
      const initialization=await rpc('initialize',{protocolVersion:'2025-06-18',clientInfo:{name:'fixture',version:'1'},capabilities:{}});
      if(initialization.error)throw new Error('initialization');
      await rpc('notifications/initialized',{},true);
      send({id,result:{sessionId}});
    }else if(stage===2&&method==='session/prompt'){
      if(params.sessionId!==sessionId||params.prompt?.[0]?.text!=='synthetic orchestration')throw new Error('unexpected prompt');
      const messageId='mcp-proof-message';
      send({id,result:{messageId}});
      update({sessionUpdate:'user_message',messageId});
      update({sessionUpdate:'state_update',state:'running'});
      // The driver must attach its receipt before the child request can take effect.
      const args={name:'session_spawn',arguments:{requestId:'5917a8d9-8101-415f-8b1a-1a8fc0009991',prompt:'synthetic child'}};
      let result;
      for(let i=0;i<20;i++){
        const response=await rpc('tools/call',args);
        if(response.result){result=response.result;break;}
        await pause(20);
      }
      const value=JSON.parse(result?.content?.[0]?.text??'null');
      if(value?.state!=='queued'||typeof value.id!=='string')throw new Error('child is not pending approval');
      update({sessionUpdate:'agent_message_chunk',messageId:'mcp-proof-output',content:{type:'text',text:value.id}});
      // Keep the parent live until the test operator asks the server to close.
    }else throw new Error('unexpected synthetic request');
    stage++;
  }
}catch{process.exitCode=1;}
