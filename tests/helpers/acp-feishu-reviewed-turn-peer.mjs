// Controlled synthetic ACP process: the test explicitly releases the first turn or tool.
import {createInterface} from 'node:readline';
import {existsSync,appendFileSync} from 'node:fs';
const [dir]=process.argv.slice(2),log=msg=>appendFileSync(dir+'/wire.jsonl',JSON.stringify(msg)+'\n');
const send=x=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...x})+'\n'),sessionId='native-feishu-test';
const update=update=>send({method:'session/update',params:{sessionId,update}});
const idle=reason=>update({sessionUpdate:'state_update',state:'idle',stopReason:reason,background:[]});
let n=0,timer;
for await(const l of createInterface({input:process.stdin})){
  const {method,id,params}=JSON.parse(l);
  if(method==='initialize')send({id,result:{protocolVersion:2,info:{name:'synthetic-feishu-peer',version:'1'},capabilities:{session:{}}}});
  else if(method==='session/new')send({id,result:{sessionId}});
  else if(method==='session/cancel'){log({cancel:true});clearInterval(timer);idle('cancelled');}
  else if(method==='session/prompt'){
    n++;log({prompt:params.prompt,idempotencyKey:params.idempotencyKey});
    if(n===2&&existsSync(dir+'/lose'))process.exit(0);
    const messageId='turn-'+n;send({id,result:{messageId}});update({sessionUpdate:'user_message',messageId});
    update({sessionUpdate:'state_update',state:'running',background:[]});
    update({sessionUpdate:'agent_message_chunk',messageId:'reply-'+n,content:{type:'text',text:'public output '+n}});
    if(n===2){idle('end_turn');continue;}
    let tool=existsSync(dir+'/tool');
    if(tool)update({sessionUpdate:'tool_call_update',toolCallId:'active-tool',status:'in_progress',kind:'read'});
    timer=setInterval(()=>{
      if(tool&&existsSync(dir+'/finished-tool')){
        tool=false;update({sessionUpdate:'tool_call_update',toolCallId:'active-tool',status:'completed',kind:'read'});
      }
      if(existsSync(dir+'/end')||existsSync(dir+'/error')){
        clearInterval(timer);idle(existsSync(dir+'/error')?'error':'end_turn');
      }
    },20);
  }else process.exit(1);
}
clearInterval(timer);
