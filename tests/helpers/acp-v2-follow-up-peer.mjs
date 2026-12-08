import {createInterface} from 'node:readline';
const mode=process.argv[2],lines=createInterface({input:process.stdin,crlfDelay:Infinity}),sessionId='fixture-same-session';
const send=frame=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...frame})+'\n');
const emit=(update,session=sessionId)=>send({method:'session/update',params:{sessionId:session,update}});
const state=(state,stopReason,session)=>emit({sessionUpdate:'state_update',state,stopReason,background:[]},session);
let phase='initialize';
function inserted(number,key){
  const messageId='fixture-user-'+number;
  send({id:key,result:{messageId}});
  emit({sessionUpdate:'user_message',messageId});
  state('running');
  emit({sessionUpdate:'agent_message_chunk',messageId:'fixture-response-'+number,content:{type:'text',text:'output '+number}});
}
for await(const line of lines){
  if(line.length>16_384){process.exitCode=1;break;}
  const {id,method,params,jsonrpc}=JSON.parse(line);
  if(jsonrpc!=='2.0'){process.exitCode=1;break;}
  if(phase==='initialize'&&method==='initialize'&&params.protocolVersion===2){
    send({id,result:{protocolVersion:2,info:{name:'fixture',version:'0.1.0'},capabilities:{session:{}}}});
    phase='open';
  }else if(phase==='open'&&method==='session/new'&&params.cwd===process.cwd()){
    send({id,result:{sessionId}});phase='first';
  }else if(phase==='first'&&method==='session/prompt'&&params.sessionId===sessionId&&
    params.idempotencyKey==='fixture-first'&&params.prompt?.[0]?.text==='fixture start'){
    inserted(1,id);
    if(mode==='queue'){phase='next';state('idle','end_turn');}
    else phase='cancel';
  }else if(phase==='cancel'&&method==='session/cancel'&&params.sessionId===sessionId&&id===undefined){
    if(mode==='foreign'){
      state('idle','cancelled','different-session');
      process.stdout.end();lines.close();process.stdin.destroy();break;
    }
    phase='next';state('idle','cancelled');
  }else if(phase==='next'&&method==='session/prompt'&&params.sessionId===sessionId&&
    params.idempotencyKey==='fixture-next'&&params.prompt?.[0]?.text==='fixture followup'){
    inserted(2,id);state('idle','end_turn');phase='done';
  }else{process.exitCode=1;break;}
}
