import assert from 'node:assert/strict';
import {createInterface} from 'node:readline';
const send=x=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...x})+'\n');
const sessionId='fixture_acp_v2';
let step=0;
for await(const line of createInterface({input:process.stdin})){
  const frame=JSON.parse(line);assert.equal(frame.jsonrpc,'2.0');
  if(step===0){
    assert.equal(frame.method,'initialize');
    assert.deepEqual(frame.params,{protocolVersion:2,capabilities:{},info:{name:'rundo',title:'Rundo',version:'0.1.0'}});
    send({id:frame.id,result:{protocolVersion:2,capabilities:{session:{}},
      info:{name:'rundo-fixture',version:'1.0.0'},authMethods:[]}});
  }else if(step===1){
    assert.equal(frame.method,'session/new');assert.deepEqual(frame.params.mcpServers,[]);
    send({id:frame.id,result:{sessionId}});
  }else if(step===2){
    assert.equal(frame.method,'session/prompt');assert.equal(frame.params.sessionId,sessionId);
    assert.match(frame.params.idempotencyKey,/^[0-9a-f-]{36}$/);
    assert.deepEqual(frame.params.prompt,[{type:'text',text:'synthetic ACP v2 turn'}]);
    send({id:frame.id,result:{messageId:'fixture_msg'}});
    send({method:'session/update',params:{sessionId,update:{sessionUpdate:'state_update',state:'running'}}});
  }else{
    assert.equal(frame.method,'session/cancel');assert.equal('id' in frame,false);
    assert.deepEqual(frame.params,{sessionId});
    send({method:'session/update',params:{sessionId,update:{sessionUpdate:'state_update',state:'idle',
      stopReason:'cancelled',privatePayload:'fixture internal message'}}});
    break;
  }
  step++;
}
