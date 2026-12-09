import {appendFileSync} from 'node:fs';
import {createInterface} from 'node:readline';

const [scenario,log]=process.argv.slice(2);
let observedAuth=false;
for await(const line of createInterface({input:process.stdin})){
  const msg=JSON.parse(line);
  appendFileSync(log,msg.method+'\n');
  const send=(frame)=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...frame})+'\n');
  const reply=(result)=>send({id:msg.id,result});
  const update=(item)=>send({method:'session/update',params:{sessionId:'auth-session',update:item}});
  switch(msg.method){
    case 'initialize':
      reply({protocolVersion:2,info:{name:'synthetic-auth-transport',version:'1.0.0'},
        capabilities:{session:{},...(scenario==='legacy-login-only'?{}:{auth:{status:{}}})},
        authMethods:[{type:'agent',methodId:'synthetic-login',name:'Sign in'}]});
      break;
    case 'auth/status':
      if(Object.keys(msg.params??{}).length)throw Error('status must not contain credentials');
      observedAuth=true;
      if(scenario==='method-error')send({id:msg.id,error:{code:-32601,message:'synthetic private diagnostic'}});
      else reply({state:scenario,accounts:[],_meta:{private:'synthetic diagnostic'}});
      break;
    case 'session/new':
      if(!observedAuth||!['authenticated','not_required'].includes(scenario))throw Error('missing reserved auth check');
      reply({sessionId:'auth-session'});
      break;
    case 'session/prompt':
      reply({messageId:'auth-prompt'});
      update({sessionUpdate:'user_message',messageId:'auth-prompt'});
      update({sessionUpdate:'state_update',state:'running'});
      update({sessionUpdate:'agent_message_chunk',messageId:'auth-reply',content:{type:'text',text:'fixture authenticated output'}});
      update({sessionUpdate:'state_update',state:'idle',stopReason:'end_turn',background:[]});
      break;
    default:throw Error('unexpected method');
  }
}
