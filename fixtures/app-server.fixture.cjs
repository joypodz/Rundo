const fs=require('node:fs');
const rl=require('node:readline').createInterface({input:process.stdin});
const send=x=>console.log(JSON.stringify(x));
let initialized=false;
const ids={threadId:'fixture-session',turnId:'fixture-turn'};
rl.on('line',line=>{
 const x=JSON.parse(line);
 const reply=result=>send({id:x.id,result});
 if(x.method==='initialize') reply({userAgent:'fixture'});
 if(x.method==='initialized') initialized=true;
 if(x.method==='thread/start' && initialized && x.params.approvalPolicy==='never') reply({thread:{id:ids.threadId}});
 if(x.method==='turn/start' && x.params.sandboxPolicy.networkAccess===false){
  reply({turn:{id:ids.turnId,status:'inProgress'}});
  const task=x.params.input[0].text;
  if(task.includes('WAIT_FOR_INTERRUPT')) return;
  if(task.includes('REQUEST_APPROVAL')){
   send({method:'item/commandExecution/requestApproval',id:'approve-1',params:ids});
   return;
  }
  send({method:'item/agentMessage/delta',params:{...ids,itemId:'msg',delta:'Preparing'}});
  fs.appendFileSync('README.md','RUNDO_TRACKED_OK\n');
  fs.writeFileSync('smoke.txt','RUNDO_NEW_OK\n');
  send({method:'item/completed',params:{...ids,item:{type:'agentMessage',id:'msg',text:'Fixture completed'}}});
  send({method:'turn/completed',params:{threadId:ids.threadId,turn:{id:ids.turnId,status:'completed'}}});
 }
 if(x.method==='turn/interrupt' && x.params.turnId===ids.turnId && x.params.threadId===ids.threadId){
  fs.writeFileSync('interrupt-observed','yes');reply({});
  send({method:'turn/completed',params:{threadId:ids.threadId,turn:{id:ids.turnId,status:'interrupted'}}});
 }
});
