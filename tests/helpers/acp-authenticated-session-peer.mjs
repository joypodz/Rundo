import {appendFileSync} from 'node:fs';
import {createInterface} from 'node:readline';

const [scenario,log]=process.argv.slice(2);
const privateError=(code)=>({code,message:'Authentication required (private test diagnostic)',data:{account:'private-test-account'}});
const newFaults={'new-auth-required':-32000,'new-http-401':401,'new-billing':402,'new-429':429,'new-text-only':-32603};
const admittedTests=['authenticated','cached-unknown-then-authenticated','not_required','prompt-auth-error','new-stall','prompt-stall',...Object.keys(newFaults)];
const delayedStatus={'cached-unknown-then-authenticated':'authenticated','cached-unknown-then-signed-out':'unauthenticated'};
let observedAuth=false;
let statusPushed=false;
for await(const line of createInterface({input:process.stdin})){
  const msg=JSON.parse(line);
  appendFileSync(log,msg.method+'\n');
  const send=(frame)=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...frame})+'\n');
  const reply=(result)=>send({id:msg.id,result});
  const update=(item)=>send({method:'session/update',params:{sessionId:'auth-session',update:item}});
  switch(msg.method){
    case 'initialize':
      if(scenario==='handshake-stall')break;
      if(scenario==='handshake-fault'){send({id:msg.id,error:privateError(-32000)});break;}
      reply({protocolVersion:2,info:{name:'synthetic-auth-transport',version:'1.0.0'},
        capabilities:{session:{},...(scenario==='legacy-login-only'?{}:{auth:{status:{}}})},
        authMethods:[{type:'agent',methodId:'synthetic-login',name:'Sign in'}]});
      break;
    case 'auth/status':
      if(Object.keys(msg.params??{}).length)throw Error('status must not contain credentials');
      observedAuth=true;
      if(scenario==='status-stall')break;
      if(scenario==='method-error')send({id:msg.id,error:{code:-32601,message:'synthetic private diagnostic'}});
      else if(scenario==='status-auth-error')send({id:msg.id,error:privateError(-32000)});
      else if(Object.hasOwn(delayedStatus,scenario)){
        reply({state:'unknown'});
        setTimeout(()=>{
          statusPushed=true;
          send({method:'auth/status_update',params:{state:delayedStatus[scenario],accounts:[{active:true,label:'private-test-account'}]}});
        },100);
      }
      else reply({state:admittedTests.includes(scenario)&&scenario!=='not_required'?'authenticated':scenario,accounts:[],_meta:{private:'synthetic diagnostic'}});
      break;
    case 'session/new':
      if(scenario==='new-stall')break;
      if(!observedAuth||!admittedTests.includes(scenario))throw Error('missing reserved auth check');
      if(Object.hasOwn(delayedStatus,scenario)&&!statusPushed)throw Error('session opened before the definitive update');
      if(Object.hasOwn(newFaults,scenario))send({id:msg.id,error:privateError(newFaults[scenario])});
      else reply({sessionId:'auth-session'});
      break;
    case 'session/prompt':
      if(scenario==='prompt-stall')break;
      if(scenario==='prompt-auth-error'){send({id:msg.id,error:privateError(-32000)});break;}
      reply({messageId:'auth-prompt'});
      update({sessionUpdate:'user_message',messageId:'auth-prompt'});
      update({sessionUpdate:'state_update',state:'running'});
      update({sessionUpdate:'agent_message_chunk',messageId:'auth-reply',content:{type:'text',text:'fixture authenticated output'}});
      update({sessionUpdate:'state_update',state:'idle',stopReason:'end_turn',background:[]});
      break;
    default:throw Error('unexpected method');
  }
}
