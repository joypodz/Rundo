import {randomUUID} from 'node:crypto';
import {existsSync} from 'node:fs';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import {discover} from './runtime-proof/session-client.mjs';

// A separate stdio session per synthetic process. The root remains active while two
// approved children execute; the harness releases it afterwards to report a normal refusal.
const sessionId=randomUUID(),messageId=randomUUID();
const send=x=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...x})+'\n');
const update=update=>send({method:'session/update',params:{sessionId,update}});
for await(const line of createInterface({input:process.stdin,crlfDelay:Infinity})){
  const {method,id,params}=JSON.parse(line);
  if(method==='initialize'&&params.protocolVersion===2)
    send({id,result:{protocolVersion:2,info:{name:'fixture-scope',version:'1'},capabilities:{session:{}}}});
  else if(method==='session/new'&&params.cwd===process.cwd()&&params.mcpServers.length===1){
    await discover(params.mcpServers);
    send({id,result:{sessionId}});
  }else if(method==='session/prompt'&&params.sessionId===sessionId&&params.prompt?.length===1){
    const input=params.prompt[0].text,root=input==='scope-root';
    if(!root&&!['step-one','step-two'].includes(input))break;
    send({id,result:{messageId}});update({sessionUpdate:'user_message',messageId});
    update({sessionUpdate:'state_update',state:'running'});
    if(root)while(!existsSync(process.argv[2]))await delay(10);
    update({sessionUpdate:'agent_message_chunk',messageId:'reply',content:{type:'text',text:'fixture output'}});
    update({sessionUpdate:'state_update',state:'idle',stopReason:root?'refusal':'end_turn',background:[]});
  }else break;
}
