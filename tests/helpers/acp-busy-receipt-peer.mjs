import {access} from 'node:fs/promises';
import {createInterface} from 'node:readline';
import {setTimeout as pause} from 'node:timers/promises';

const release=process.argv[2],sessionId='receipt-test-session',messageId='receipt-test-prompt';
const send=body=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...body})+'\n');
const update=update=>send({method:'session/update',params:{sessionId,update}});
for await(const line of createInterface({input:process.stdin})){
  const {id,method,params}=JSON.parse(line);
  if(method==='initialize'&&params.protocolVersion===2)
    send({id,result:{protocolVersion:2,info:{name:'receipt-test-peer',version:'1'},capabilities:{session:{}}}});
  else if(method==='session/new'&&params.mcpServers.length===0)send({id,result:{sessionId}});
  else if(method==='session/prompt'&&params.sessionId===sessionId&&/^[a-f0-9-]{36}:start$/.test(params.idempotencyKey)&&
    params.prompt?.[0]?.text==='synthetic blocked worker'){
    send({id,result:{messageId}});
    update({sessionUpdate:'user_message',messageId});
    update({sessionUpdate:'state_update',state:'running'});
    update({sessionUpdate:'agent_message_chunk',messageId:'receipt-test-output',content:{type:'text',text:'holding before final reply'}});
    // No fixed "slow" delay. Only the test/benchmark can release this foreground turn.
    while(!await access(release).then(()=>true,()=>false))await pause(10);
    update({sessionUpdate:'state_update',state:'idle',stopReason:'end_turn',background:[]});
  }else send({id,error:{code:-32601,message:'unsupported synthetic method'}});
}
