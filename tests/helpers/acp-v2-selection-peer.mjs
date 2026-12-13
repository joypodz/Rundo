import {appendFileSync,existsSync} from 'node:fs';
import {createInterface} from 'node:readline';
import {setTimeout as pause} from 'node:timers/promises';

const [scenario,log]=process.argv.slice(2),sessionId='fixture-owned-session';
const send=fields=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...fields})+'\n');
const catalog=(model,effort='light',effortId='depth')=>[
  {type:'select',configId:'engine',category:'model',name:'Synthetic Engine',currentValue:model,
    options:[{groupId:'test',name:'Synthetic',options:[
      {value:'fixture/a',name:'Worker A'},{value:'fixture/b',name:'Worker B'},
    ]}]},
  {type:'select',configId:effortId,category:'thought_level',name:'Synthetic Effort',currentValue:effort,
    options:(scenario==='api-picker'?['light','regular','high','persistent']:model==='fixture/b'?['light','heavy']:['light','regular']).map(value=>({value,name:value}))},
];
let model=scenario==='unchanged'?'fixture/b':'fixture/a',effort=scenario==='unchanged'?'heavy':'light';
for await(const line of createInterface({input:process.stdin})){
  const {id,method,params}=JSON.parse(line);
  appendFileSync(log,JSON.stringify({method,...(method==='session/set_config_option'?{configId:params.configId,value:params.value}:{}),
    ...(method==='session/new'&&scenario.startsWith('api-')?{emptyMcp:params.mcpServers?.length===0}:{}),
    ...(params.sessionId?{sessionId:params.sessionId}:{}),...(method==='session/prompt'?{model,effort,key:params.idempotencyKey}:{})})+'\n');
  if(method==='initialize'&&params.protocolVersion===2){
    send({id,result:{protocolVersion:2,info:{name:'choice-fixture',version:'1'},capabilities:{session:{},...(scenario.startsWith('api-')?{auth:{status:{}}}:{})}}});
  }else if(method==='auth/status'&&scenario.startsWith('api-')){
    send({id,result:{state:scenario==='api-no-login'?'unauthenticated':'not_required',accounts:[]}});
  }else if(method==='session/new'){
    send({id,result:{sessionId,...(scenario==='none'?{}:{configOptions:catalog(model,effort)})}});
    if(scenario==='stale'){
      const wait=setInterval(()=>{
        if(!existsSync(log+'.release'))return;
        clearInterval(wait);
        model='fixture/a';effort='regular';
        send({method:'session/update',params:{sessionId,update:{sessionUpdate:'config_option_update',configOptions:catalog(model,effort)}}});
      },5);wait.unref();
    }
  }else if(method==='session/set_config_option'&&params.sessionId===sessionId&&params.type==='id'){
    if(params.configId==='engine'&&params.value==='fixture/b'){
      if(scenario!=='refuse-model')model='fixture/b';
    }else if(scenario==='api-picker'&&params.configId==='depth'&&['regular','high','persistent'].includes(params.value)){
      effort=params.value;
    }else if(scenario==='api-flow'&&params.configId==='depth'&&params.value==='regular'&&model==='fixture/a'){
      effort='regular';
    }else if(params.configId==='depth'&&params.value==='heavy'&&model==='fixture/b'){
      if(scenario!=='clamp')effort='heavy';
      if(scenario==='revert-model'){model='fixture/a';effort='regular';}
    }else{send({id,error:{code:-32602,message:'unexpected request'}});continue;}
    if(scenario==='flow-wait'&&params.configId==='depth')
      while(!existsSync(log+'.release'))await pause(5);
    send({id,result:{configOptions:catalog(model,effort,scenario==='removed'?'replacement':'depth')}});
  }else if(method==='session/prompt'&&(scenario.startsWith('flow')||scenario==='api-flow'||scenario==='api-picker'||scenario==='api-browser-flow')&&params.sessionId===sessionId&&
    /^[a-f0-9-]{36}:start$/.test(params.idempotencyKey)&&(params.prompt[0]?.text==='synthetic'||scenario==='api-browser-flow'&&params.prompt[0]?.text==='second fixture turn')){
    if(scenario==='flow-lose-ack')process.exit(0);
    const messageId='fixture-insertion';
    send({id,result:{messageId}});
    const update=update=>send({method:'session/update',params:{sessionId,update}});
    update({sessionUpdate:'user_message',messageId});
    update({sessionUpdate:'state_update',state:'running'});
    if(scenario==='api-browser-flow'&&params.prompt[0]?.text==='synthetic')
      while(!existsSync(log+'.release'))await pause(5);
    update({sessionUpdate:'agent_message_chunk',messageId:'fixture-reply',content:{type:'text',text:params.prompt[0]?.text==='second fixture turn'?'second inline fixture answer':'fixture selection accepted'}});
    update({sessionUpdate:'state_update',state:'idle',stopReason:'end_turn',background:[]});
  }else if(method==='session/prompt'&&params.sessionId===sessionId&&params.idempotencyKey==='selection:first'&&params.prompt[0]?.text==='synthetic'){
    send({id,result:{messageId:'fixture-insertion'}});
  }else{send({id,error:{code:-32601,message:'unexpected fixture method'}});}
}
