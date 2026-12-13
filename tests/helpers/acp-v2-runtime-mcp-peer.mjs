import {discover} from './runtime-proof/session-client.mjs';
import {createInterface} from 'node:readline';
import {setTimeout as pause} from 'node:timers/promises';

const calls=createInterface({input:process.stdin,crlfDelay:Infinity});
const sessionId='private-fixture-session';
const send=value=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...value})+'\n');
const update=update=>send({method:'session/update',params:{sessionId,update}});
let rpc,stage=0;
try{
  for await(const line of calls){
    const {method,params,id}=JSON.parse(line);
    if(stage===0&&method==='initialize'){
      send({id,result:{protocolVersion:2,info:{name:'mcp-peer',version:'1'},capabilities:{session:{}}}});
    }else if(stage===1&&method==='session/new'){
      if(params.cwd!==process.cwd()||params.mcpServers.length!==1)throw new Error('wrong fixture scope');
      rpc=await discover(params.mcpServers);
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
