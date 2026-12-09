import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {FakeAgentDriver,type FakeScenario} from '../../packages/agent-drivers/test/fake-agent-driver.ts';

const requested=process.argv[2]??'stream';
const scenarios=new Set<string>(['stream','approval','artifact','failure','timeout']);
if(!scenarios.has(requested))throw Error('Unknown development fixture scenario');
const scenario=requested as FakeScenario;

const sessionId='rundo-dev-fixture';
type RpcFrame={id?:string|number;method?:string;params?:{
  protocolVersion?:number;sessionId?:string;prompt?:Array<{type:string;text?:string}>;idempotencyKey?:string;
};result?:{outcome?:{outcome?:string;optionId?:string}}};
const send=(frame:object)=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...frame})+'\n');
const update=(item:object)=>send({method:'session/update',params:{sessionId,update:item}});
const reply=(id:RpcFrame['id'],result:object)=>send({id,result});
const reject=(id:RpcFrame['id'],code:number,message:string)=>{
  if(id!==undefined)send({id,error:{code,message}});
};
const state=(status:'running'|'idle',stopReason?:'end_turn'|'cancelled'|'error')=>
  update({sessionUpdate:'state_update',state:status,...(stopReason?{stopReason,background:[]}:{})});

type Turn={id:string;externalId:string;timer?:NodeJS.Timeout;permissionId?:string};
let active:Turn|undefined,initialized=false,opened=false,sequence=0;
const driver=new FakeAgentDriver({scenario,onEvent(event){
  const turn=active;
  if(!turn||event.externalId!==turn.externalId)return;
  const chunk=(text:string)=>update({sessionUpdate:'agent_message_chunk',messageId:turn.id+'-reply',
    content:{type:'text',text}});
  if(event.kind==='text')chunk(event.text);
  else if(event.kind==='artifact')chunk('模拟产物：'+event.path+'\n'+event.contents);
  else{
    turn.permissionId=turn.id+'-read';
    // Take only the same read-approval route the real ACP driver uses, with a fixed path.
    // This peer never reads the file itself; approval only drives the fixture result.
    const path=join(process.cwd(),event.path);
    send({method:'session/request_permission',id:turn.permissionId,params:{
      sessionId,title:'读取本地模拟文件',subject:{type:'tool_call',toolCall:{
        toolCallId:turn.permissionId,kind:'read',locations:[{path}],rawInput:{path},
      }},options:[{optionId:'once',name:'Allow once',kind:'allow_once'}],
    }});
  }
}});

function schedule(turn:Turn){
  turn.timer=setTimeout(async()=>{
    if(active!==turn)return;
    const result=await driver.getStatus(turn.externalId);
    if(active!==turn)return;
    if(result.state==='running'){
      if(!turn.permissionId)schedule(turn);
      return;
    }
    active=undefined;
    // A completed review has no earlier reply chunk; terminal evidence needs both.
    if(result.state==='failed'||result.state==='succeeded'&&scenario==='approval')
      update({sessionUpdate:'agent_message_chunk',messageId:turn.id+'-result',content:{type:'text',text:result.summary}});
    state('idle',result.state==='failed'?'error':result.state==='cancelled'?'cancelled':'end_turn');
  },scenario==='timeout'?300:70);
}

const lines=createInterface({input:process.stdin,crlfDelay:Infinity});
for await(const line of lines){
  if(line.length>512_000)break;
  const message=JSON.parse(line) as RpcFrame;
  const {id,method,params}=message;
  if(!method&&active?.permissionId&&id===active.permissionId){
    const outcome=message.result?.outcome;
    driver.respondToApproval(active.externalId,outcome?.outcome==='selected'&&outcome.optionId==='once');
    active.permissionId=undefined;
    schedule(active);
  }else if(method==='initialize'&&params?.protocolVersion===2&&!initialized){
    initialized=true;
    reply(id,{protocolVersion:2,info:{name:'rundo-dev-fixture',version:'1.0.0'},
      capabilities:{session:{},auth:{status:{}}}});
  }else if(method==='auth/status'&&initialized)reply(id,{state:'not_required',accounts:[]});
  else if(method==='session/new'&&initialized&&!opened){
    opened=true;
    reply(id,{sessionId});
  }else if(method==='session/prompt'&&opened&&params?.sessionId===sessionId&&!active){
    const prompt=params.prompt?.filter(item=>item.type==='text').map(item=>item.text??'').join('\n').trim();
    if(!prompt){reject(id,-32602,'Missing fixture prompt');continue;}
    const messageId='fixture-turn-'+(++sequence);
    const {externalId}=await driver.start({runId:messageId,idempotencyKey:params.idempotencyKey??messageId,prompt});
    active={id:messageId,externalId};
    reply(id,{messageId});
    update({sessionUpdate:'user_message',messageId});
    state('running');
    if(scenario==='timeout')update({sessionUpdate:'agent_message_chunk',messageId:messageId+'-reply',
      content:{type:'text',text:'模拟等待中'}});
    schedule(active);
  }else if(method==='session/cancel'&&opened&&params?.sessionId===sessionId){
    if(active){
      clearTimeout(active.timer);
      await driver.requestCancel(active.externalId,active.id+':cancel');
      active=undefined;
      state('idle','cancelled');
    }
    if(id!==undefined)reply(id,{});
  }else reject(id,-32601,'Unsupported development fixture request');
}
clearTimeout(active?.timer);
