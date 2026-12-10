import {spawn} from 'node:child_process';
import {appendFileSync,existsSync} from 'node:fs';
import {setTimeout as pause} from 'node:timers/promises';
import {createInterface} from 'node:readline';

// This fixture is synthetic and only implements a single allowlisted conversation.
const mode=process.argv[2], approvedKey=process.argv[3],lines=createInterface({input:process.stdin,crlfDelay:Infinity});
const rateMode=mode?.startsWith('rate-limit-');
const waitForQueue=mode?.startsWith('rate-limit-queued');
const oneFallback=['one-fallback-proof','one-fallback-lose-ack'].includes(mode);
const handoff=oneFallback||['handoff-rate-target','handoff-proof','handoff-cancel','handoff-background-cancel','handoff-lose-ack'].includes(mode);
const handoffLog=process.argv[4];
if(handoff)appendFileSync(handoffLog,JSON.stringify({event:'spawn'})+'\n');
const sessionId='fixture-session',messageId='fixture-user';
const send=frame=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...frame})+'\n');
const update=(update,id=sessionId)=>send({method:'session/update',params:{sessionId:id,update}});
let stage=0;
for await(const line of lines){
  if(line.length>16384){process.exitCode=1;break;}
  const request=JSON.parse(line),{method,params,id}=request;
  if(request.jsonrpc!=='2.0'){process.exitCode=1;break;}
  if(waitForQueue&&stage>=3&&method==='session/prompt')
    appendFileSync(handoffLog,JSON.stringify({event:'unexpected-followup'})+'\n');
  if(stage===0&&method==='initialize'&&params.protocolVersion===2){
    if(['proved-terminal','busy-terminal','long-terminal'].includes(mode)&&process.env.PATH!==process.cwd()){process.exitCode=1;break;}
    const negotiated=rateMode&&mode!=='rate-limit-unnegotiated'&&params.capabilities?._meta?.jetbrains?.air?.capabilities?.includes('sessionFailure');
    send({id,result:{protocolVersion:2,info:{name:'local-fixture',version:'0.0.1'},capabilities:{session:{}},
      ...(negotiated?{_meta:{jetbrains:{air:{version:1,capabilities:['sessionFailure']}}}}:{})}});
  }else if(stage===1&&method==='session/new'&&params.cwd===process.cwd()&&
    params.additionalDirectories.length===0&&params.mcpServers.length===0){
    if(oneFallback&&existsSync(handoffLog+'.hold')){
      appendFileSync(handoffLog,JSON.stringify({event:'handshake'})+'\n');
      while(existsSync(handoffLog+'.hold'))await pause(10);
    }
    send({id,result:{sessionId}});
  }else if(stage===2&&method==='session/prompt'&&params.sessionId===sessionId&&
    (oneFallback?params.prompt?.length===1&&params.prompt[0]?.text==='Only report the synthetic verification result; do not change files.':mode==='handoff-rate-target'?params.prompt?.[0]?.text?.startsWith('请根据已核对的交接摘要'):params.prompt?.[0]?.text==='synthetic approved text')&&
    (['fixture-turn','fixture-task:start',approvedKey].filter(Boolean).includes(params.idempotencyKey)||
      ((['proved-terminal','busy-terminal','long-terminal','rollback-clear'].includes(mode)||(handoff||rateMode)&&approvedKey==='durable-fixture')&&/^[a-f0-9-]{36}:start$/.test(params.idempotencyKey)))){
    if(handoff){
      appendFileSync(handoffLog,JSON.stringify({event:'prompt',prompt:params.prompt})+'\n');
      if(mode==='handoff-lose-ack'||mode==='one-fallback-lose-ack')process.exit(0);
    }
    send({id,result:{messageId}});
    update({sessionUpdate:'state_update',state:'idle',stopReason:'end_turn'});
    if(mode==='unowned'){
      update({sessionUpdate:'user_message',messageId},'other-session');
      update({sessionUpdate:'state_update',state:'running'},'other-session');
      update({sessionUpdate:'state_update',state:'idle',stopReason:'end_turn'},'other-session');
      continue;
    }
    update({sessionUpdate:'usage_update',used:1,size:12345});
    update({sessionUpdate:'tool_call_update',toolCallId:'pre-ack',kind:'read',status:'completed'});
    update({sessionUpdate:'user_message',messageId});
    update({sessionUpdate:'state_update',state:'running'});
    update({sessionUpdate:'usage_update',used:104,size:16384,cost:{amount:0.42,currency:'USD'}});
    update({sessionUpdate:'usage_update',used:257,size:10,cost:{amount:42,currency:'USD'}});
    update({sessionUpdate:'usage_update',used:104,size:16384,cost:{amount:123,currency:'credits'}});
    update({sessionUpdate:'tool_call_update',toolCallId:'safe-search',kind:'search',status:'in_progress',title:'fixture sensitive text'});
    update({sessionUpdate:'tool_call_update',toolCallId:'safe-search',status:'completed'});
    update({sessionUpdate:'tool_call_update',toolCallId:'safe-search',status:'completed'});
    update({sessionUpdate:'tool_call_update',toolCallId:'failed-read',kind:'read',status:'failed'});
    update({sessionUpdate:'tool_call_update',toolCallId:'extension',kind:'unknown',status:'completed'});
    if(mode==='main-worker-boundary')update({sessionUpdate:'agent_thought_chunk',messageId:'fixture-thought',
      content:{type:'text',text:'synthetic private thought marker'}});
    update({sessionUpdate:'agent_message_chunk',messageId:'fixture-agent',content:{type:'text',text:'fixture output'}});
    if(rateMode){
      // ACP v2.13.0 AIR projects Codex errors to broad groups. A spending cap,
      // exhausted usage, and a connection error do not identify an unpaid invoice.
      const billingBoundary={
        'rate-limit-usage-only':['limit',[]],
        'rate-limit-generic-provider':['service',['retry']],
        'rate-limit-connection':['connection',['retry','new_session']],
      }[mode];
      const [category,actions]=billingBoundary??['limit',['retry']];
      const diagnostic=billingBoundary?'synthetic private 402 payment required / insufficient_quota':'Synthetic private vendor diagnostic';
      const failure={id:'turn-1:error',revision:1,severity:mode==='rate-limit-warning'?'warning':'error',category,actions,title:diagnostic};
      const fail=()=>update({sessionUpdate:'state_update',state:'idle',stopReason:'error',
        background:mode.endsWith('-busy')?[{type:'terminal',terminalId:'fixture-bg'}]:[],
        error:{code:-32603,message:diagnostic},
        _meta:{jetbrains:{air:{version:1,sessionFailure:failure}}}});
      if(waitForQueue){
        const timer=setInterval(()=>{
          if(!existsSync(handoffLog+'.release'))return;
          clearInterval(timer);fail();
        },25);
        timer.unref();
      }else fail();
    }else if(mode==='rollback-clear'||mode==='rollback-unknown'){
      appendFileSync('tracked.txt','worker edit\n');
      if(mode==='rollback-clear')
        update({sessionUpdate:'state_update',state:'idle',stopReason:'end_turn',background:[]});
      else update({sessionUpdate:'state_update',state:'idle',stopReason:'end_turn',
        background:[{type:'terminal',terminalId:'fixture-background'}]});
    }else if(mode==='permission'){
      const path=process.cwd()+'/approval.txt';
      setTimeout(()=>send({method:'session/request_permission',id:'read-permission',params:{
        sessionId,title:'Read synthetic workspace file',
        subject:{type:'tool_call',toolCall:{toolCallId:'fixture-read',kind:'read',locations:[{path}],rawInput:{path}}},
        options:[{optionId:'once',name:'Once',kind:'allow_once'},{optionId:'always',name:'Always',kind:'allow_always'}],
      }}),25);
    }else if(mode==='retirement-clear'||mode==='retirement-live-group'||mode==='retirement-open-tool'){
      if(mode==='retirement-live-group'){
        // Keep a short-lived process in the worker's group, but leave its stdio unconnected.
        const child=spawn(process.execPath,['-e','setTimeout(()=>{},900)'],{stdio:'ignore'});child.unref();
      }
      if(mode==='retirement-open-tool')update({sessionUpdate:'tool_call_update',toolCallId:'still-running',kind:'edit',status:'in_progress'});
      update({sessionUpdate:'state_update',state:'idle',stopReason:'end_turn',background:[]});
    }else if(oneFallback||mode==='proved-terminal'||mode==='handoff-proof'||mode==='handoff-rate-target')update({sessionUpdate:'state_update',state:'idle',stopReason:'end_turn',background:[]});
    else if(mode==='long-terminal')setTimeout(()=>update({sessionUpdate:'state_update',state:'idle',stopReason:'end_turn',background:[]}),31_250);
    else if(mode==='chat-lane')setTimeout(()=>update({sessionUpdate:'state_update',state:'idle',stopReason:'end_turn',background:[]}),4000);
    else if(mode==='busy-terminal')update({sessionUpdate:'state_update',state:'idle',stopReason:'end_turn',background:[{type:'terminal',terminalId:'fixture-background'}]});
    else if(!['cancel','foreign-cancel','background-cancel','handoff-cancel','handoff-background-cancel'].includes(mode))update({sessionUpdate:'state_update',state:'idle',stopReason:'end_turn'});
  }else if(stage===3&&mode==='permission'&&id==='read-permission'){
    const outcome=request.result?.outcome;
    if(outcome?.outcome!=='selected'||outcome.optionId!=='once'){process.exitCode=1;break;}
    update({sessionUpdate:'state_update',state:'idle',stopReason:'end_turn'});
  }else if(stage===3&&method==='session/cancel'&&id===undefined&&params.sessionId===sessionId&&
    ['cancel','foreign-cancel','background-cancel','handoff-cancel','handoff-background-cancel'].includes(mode)){
    if(handoff)appendFileSync(handoffLog,JSON.stringify({event:'cancel'})+'\n');
    update({sessionUpdate:'state_update',state:'idle',stopReason:'cancelled'},'other-session');
    if(mode==='foreign-cancel')setTimeout(()=>{lines.close();process.stdin.destroy();},150);
    else setTimeout(()=>update({sessionUpdate:'state_update',state:'idle',stopReason:'cancelled',
      background:['background-cancel','handoff-background-cancel'].includes(mode)?[{type:'terminal',terminalId:'fixture-bg'}]:[]}),150);
  }else{process.exitCode=1;break;}
  stage++;
}
