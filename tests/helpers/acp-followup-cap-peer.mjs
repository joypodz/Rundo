import {appendFile,access} from 'node:fs/promises';
import {createInterface} from 'node:readline';
import {setTimeout as pause} from 'node:timers/promises';
import {join} from 'node:path';

const [root,mode]=process.argv.slice(2),sessionId='turn-cap-peer';
const send=body=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...body})+'\n');
const update=body=>send({method:'session/update',params:{sessionId,update:body}});
let turns=0;
for await(const line of createInterface({input:process.stdin})){
  const {method,params,id}=JSON.parse(line);
  if(method==='initialize')send({id,result:{protocolVersion:2,info:{name:'cap-fixture',version:'1'},capabilities:{session:{}}}});
  else if(method==='session/new')send({id,result:{sessionId}});
  else if(method==='session/prompt'&&params.sessionId===sessionId){
    const n=++turns,messageId='turn-'+n;
    if(n===2&&mode==='lost-insertion-receipt'){
      // Hold the observation behind a test-controlled barrier. A durable
      // claim may be visible before this process even reads its stdin.
      while(!await access(join(root,'allow-observation')).then(()=>true,()=>false))await pause(10);
    }
    await appendFile(join(root,'observed'),'prompt:'+params.prompt[0].text+'\n');
    if(n===2&&mode==='lost-insertion-receipt')process.exit(0);
    send({id,result:{messageId}});
    update({sessionUpdate:'user_message',messageId});
    update({sessionUpdate:'state_update',state:'running'});
    update({sessionUpdate:'agent_message_chunk',messageId:'output-'+n,content:{type:'text',text:'fixture assistant '+n}});
    void (async()=>{
      // The test controls each foreground stop independently. No timer predicts completion.
      while(!await access(join(root,'finish-'+n)).then(()=>true,()=>false))await pause(10);
      if(mode==='open-tool'&&n===1)update({sessionUpdate:'tool_call_update',toolCallId:'open-tool',kind:'edit',status:'in_progress'});
      update({sessionUpdate:'state_update',state:'idle',stopReason:'end_turn',background:[]});
    })();
  }else{
    await appendFile(join(root,'observed'),'unexpected:'+method+'\n');
    send({id,error:{code:-32601,message:'not implemented'}});
  }
}
