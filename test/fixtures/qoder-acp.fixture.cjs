const fs=require('node:fs');
const rl=require('node:readline').createInterface({input:process.stdin});
const send=msg=>console.log(JSON.stringify({jsonrpc:'2.0',...msg}));
const sessionId='fixture-session';
let waitId;
rl.on('line',line=>{
 const x=JSON.parse(line);
 const reply=result=>send({id:x.id,result});
 if(x.method==='initialize') reply({protocolVersion:1,agentCapabilities:{loadSession:false},authMethods:[]});
 if(x.method==='session/new' && x.params.cwd===process.cwd() && x.params.mcpServers.length===0) reply({sessionId});
 if(x.method==='session/prompt' && x.params.sessionId===sessionId){
  const task=x.params.prompt[0].text;
  if(task.includes('WAIT_FOR_INTERRUPT')){waitId=x.id;return;}
  if(task.includes('REQUEST_APPROVAL')){
   waitId=x.id;
   send({method:'session/request_permission',id:'permission-1',params:{sessionId,toolCall:{toolCallId:'tool-1'},options:[{optionId:'allow',kind:'allow_once',name:'Allow'}]}});
   return;
  }
  fs.appendFileSync('README.md','RUNDO_TRACKED_OK\n');
  fs.writeFileSync('smoke.txt','RUNDO_NEW_OK\n');
  send({method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'Fixture '}}}});
  send({method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'completed'}}}});
  reply({stopReason:'end_turn'});
 }
 if(x.method==='session/cancel' && x.id===undefined && x.params.sessionId===sessionId && waitId){
  fs.writeFileSync('interrupt-observed','yes');send({id:waitId,result:{stopReason:'cancelled'}});
 }
 if(x.id==='permission-1' && x.result?.outcome?.outcome==='cancelled' && waitId) {
  fs.writeFileSync('approval-denied','yes');send({id:waitId,result:{stopReason:'end_turn'}});
 }
});
