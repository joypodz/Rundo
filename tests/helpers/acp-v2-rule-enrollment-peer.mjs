import {appendFileSync,existsSync} from 'node:fs';
import {createInterface} from 'node:readline';
import {setTimeout as wait} from 'node:timers/promises';
const [log,hold]=process.argv.slice(2),sessionId='rule-fixture',messageId='opening';
const send=m=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...m})+'\n');
const note=m=>appendFileSync(log,JSON.stringify(m)+'\n');
const update=update=>send({method:'session/update',params:{sessionId,update}});
let model=existsSync(log+'.catalog-deep')?'deep':'brisk',effort='low';
const choices=(configId,category,currentValue,values)=>({type:'select',name:configId,configId,category,currentValue,
  options:values.map(value=>({value,name:value}))});
const catalog=()=>[choices('engine','model',model,['brisk','deep']),choices('depth','thought_level',effort,['low','high'])];
for await(const line of createInterface({input:process.stdin})){
  const {id,method,params}=JSON.parse(line);note({method,...(method==='session/prompt'?{text:params.prompt[0]?.text,model,effort}:{}),...(method==='session/set_config_option'?{configId:params.configId}:{})});
  if(method==='initialize')send({id,result:{protocolVersion:2,info:{name:'rule-fixture',version:'1'},capabilities:{session:{},auth:{status:{}}}}});
  else if(method==='auth/status')send({id,result:{state:'not_required',accounts:[]}});
  else if(method==='session/new'){
    while(existsSync(hold))await wait(10);
    send({id,result:{sessionId,configOptions:catalog()}});
  }else if(method==='session/set_config_option'){
    if(params.configId==='engine'&&params.value==='deep')model='deep';else if(params.configId==='depth'&&params.value==='high')effort='high';else break;
    send({id,result:{configOptions:catalog()}});
  }else if(method==='session/prompt'){
    send({id,result:{messageId}});update({sessionUpdate:'user_message',messageId});
    update({sessionUpdate:'state_update',state:'running'});
    update({sessionUpdate:'agent_message_chunk',messageId:'reply',content:{type:'text',text:'verified'}});
    update({sessionUpdate:'state_update',state:'idle',stopReason:'end_turn',background:[]});
  }else break;
}
