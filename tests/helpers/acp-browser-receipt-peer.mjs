// Private synthetic transport. Only the exact browser challenge can produce a correlated receipt.
import assert from 'node:assert/strict';
import {appendFileSync} from 'node:fs';
import {createInterface} from 'node:readline';

const [log,challenge]=process.argv.slice(2);
const note=(event,details={})=>appendFileSync(log,JSON.stringify({event,...details})+'\n');
const send=frame=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...frame})+'\n');
const sessionId='browser-receipt-session';
const update=item=>send({method:'session/update',params:{sessionId,update:item}});
note('spawn');
let initialized=false,opened=false;
for await(const line of createInterface({input:process.stdin})){
  const {id,method,params}=JSON.parse(line);
  const reply=result=>send({id,result});
  if(method==='initialize'&&!initialized){
    initialized=true;note(method);
    reply({protocolVersion:2,info:{name:'browser-receipt',version:'1.0.0'},
      capabilities:{session:{},auth:{status:{}}},authMethods:[]});
  }else if(initialized&&method==='auth/status'){
    note(method);reply({state:'not_required',accounts:[]});
  }else if(initialized&&!opened&&method==='session/new'){
    note(method);opened=true;reply({sessionId});
  }else if(opened&&method==='session/prompt'){
    note(method,{key:params.idempotencyKey,text:params.prompt?.[0]?.text});
    assert.equal(params.sessionId,sessionId);assert.equal(params.prompt?.length,1);
    assert.equal(params.prompt[0].text,challenge);
    reply({messageId:'browser-prompt'});
    update({sessionUpdate:'user_message',messageId:'browser-prompt'});
    update({sessionUpdate:'state_update',state:'running'});
    update({sessionUpdate:'agent_message_chunk',messageId:'browser-output',content:{type:'text',text:'回执：'+challenge}});
    update({sessionUpdate:'state_update',state:'idle',stopReason:'end_turn',background:[]});
  }else throw Error('Unexpected synthetic ACP request');
}
