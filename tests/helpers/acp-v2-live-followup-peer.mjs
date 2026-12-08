import {createInterface} from 'node:readline';
const mode=process.argv[2];
const lines=createInterface({input:process.stdin,crlfDelay:Infinity});
const sessionId='live-fixture';
const send=value=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...value})+'\n');
const update=update=>send({method:'session/update',params:{sessionId,update}});
function turn(id,messageId,text){
  send({id,result:{messageId}});
  update({sessionUpdate:'user_message',messageId});
  update({sessionUpdate:'state_update',state:'running'});
  update({sessionUpdate:'agent_message_chunk',messageId:'output-'+messageId,content:{type:'text',text}});
}
let stage=0;
for await(const line of lines){
  const {id,method,params}=JSON.parse(line);
  if(stage===0&&method==='initialize'){
    send({id,result:{protocolVersion:2,info:{name:'live-fixture',version:'1'},capabilities:{session:{}}}});
  }else if(stage===1&&method==='session/new'&&params.mcpServers.length===0){
    send({id,result:{sessionId}});
  }else if(stage===2&&method==='session/prompt'&&params.sessionId===sessionId&&
    params.idempotencyKey.endsWith(':start')&&params.prompt[0]?.text==='first'){
    turn(id,'initial','first');
    if(mode==='queue')setTimeout(()=>update({sessionUpdate:'state_update',state:'idle',stopReason:'end_turn',background:[]}),750);
  }else if(stage===3&&mode==='steer'&&method==='session/cancel'&&params.sessionId===sessionId&&id===undefined){
    update({sessionUpdate:'state_update',state:'idle',stopReason:'cancelled',background:[]});
  }else if(stage===(mode==='steer'?4:3)&&method==='session/prompt'&&params.sessionId===sessionId&&
    /^[a-z0-9-]{1,64}$/.test(params.idempotencyKey)&&params.prompt[0]?.text==='approved supplement'){
    turn(id,'next','second');
    update({sessionUpdate:'state_update',state:'idle',stopReason:'end_turn',background:[]});
  }else{process.exitCode=1;break;}
  stage++;
}
