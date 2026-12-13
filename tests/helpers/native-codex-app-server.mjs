// Synthetic app-server on the far side of the actual locked ACP bridge.
// Never use a real Agent, inspect a login, open a network connection or serve a tool.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {appendFileSync,existsSync} from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';
import {createInterface} from 'node:readline';

export async function syntheticAppServer(log,policyLog,burst,https=false,signedIn=true,askCommand=false,picker=false){
  assert.equal(process.argv[2],'app-server');
  assert.equal(process.env.OPENAI_API_KEY,undefined);
  assert.equal(process.env.RUNDO_HOME,undefined);
  assert.equal(process.env.CODEX_HOME,undefined);
  if(https){
    const provider=JSON.parse(process.env.CODEX_CONFIG);
    const key=provider.model_provider;
    assert.match(key,/^rundo-https-[a-f0-9-]{36}$/);
    assert.deepEqual(provider,{model_provider:key,model_providers:{[key]:{
      name:'OpenAI',wire_api:'responses',requires_openai_auth:true,supports_websockets:false,
    }}});
    assert(process.argv.includes('model_provider="'+key+'"'));
  }else assert.equal(process.env.CODEX_CONFIG,undefined);
  const threadId=randomUUID(),cwd=process.cwd();
  const profile={id:'fixture',model:'fixture',displayName:'Fixture',description:'Synthetic model',
    supportedReasoningEfforts:(picker?['low','medium','high','xhigh']:['medium']).map(reasoningEffort=>({reasoningEffort,description:'Synthetic'})),
    ...(picker?{additionalSpeedTiers:['fast']}:{}),defaultReasoningEffort:'medium',
    inputModalities:['text'],supportsPersonality:false,isDefault:true,hidden:false};
  const send=data=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...data})+'\n');
  const notify=(method,params)=>send({method,params:{threadId,...params}});
  let afterPermission;
  for await(const line of createInterface({input:process.stdin})){
    const {method,params,id,result}=JSON.parse(line);
    if(afterPermission&&id===5050){
      appendFileSync(log,'decision-'+result?.decision+'\n');
      afterPermission();afterPermission=undefined;continue;
    }
    appendFileSync(log,method+'\n');
    if(id===undefined)continue;
    const reply=result=>send({id,result});
    switch(method){
      case 'initialize':reply({userAgent:'synthetic',codexHome:cwd});break;
      case 'config/read':reply({config:{model_provider:https?JSON.parse(process.env.CODEX_CONFIG).model_provider:'openai',model:'fixture'},origins:{},layers:[]});break;
      case 'configRequirements/read':reply({requirements:null});break;
      case 'account/read':reply({account:signedIn?{type:'apiKey'}:null,requiresOpenaiAuth:true});break;
      case 'model/list':reply({data:picker?[profile,{...profile,id:'fixture-plus',model:'fixture-plus',displayName:'Fixture Plus',isDefault:false}]:[profile],nextCursor:null});break;
      case 'skills/list':
      case 'thread/backgroundTerminals/list':
      case 'permissionProfile/list':
      case 'mcpServerStatus/list':
      case 'experimentalFeature/list':
      case 'collaborationMode/list':reply({data:[],nextCursor:null});break;
      case 'thread/start':
        assert.equal(params.cwd,cwd);
        if(https){
          const config=JSON.parse(process.env.CODEX_CONFIG);
          assert.equal(params.config.model_provider,config.model_provider);
          assert.deepEqual(params.config.model_providers,config.model_providers);
        }
        reply({thread:{id:threadId,cwd,status:{type:'idle'},turns:[],path:null,ephemeral:true},
          model:'fixture',modelProvider:https?params.config.model_provider:'openai',reasoningEffort:'medium',cwd,approvalPolicy:'never',
          sandbox:{type:'readOnly',networkAccess:false}});
        break;
      case 'thread/name/set':
        assert.equal(params.threadId,threadId);
        assert.equal(params.name,'Rundo');
        reply({});notify('thread/name/updated',{threadName:'Rundo'});break;
      case 'turn/start':{
        assert.equal(params.threadId,threadId);
        const turnId=randomUUID();
        const prompt=params.input.find(item=>item.type==='text')?.text;
        if(burst)assert.match(prompt,/^Synthetic burst [0-9]$/);
        else assert(params.input.some(item=>item.text==='Only a synthetic check'));
        if(picker)appendFileSync(log,'settings-'+JSON.stringify([params.model,params.effort,params.serviceTier])+'\n');
        if(policyLog)appendFileSync(policyLog,JSON.stringify({
          policy:params.approvalPolicy,reviewer:params.approvalsReviewer,
          sandbox:params.sandboxPolicy?.type,network:params.sandboxPolicy?.networkAccess,
        })+'\n');
        const turn={id:turnId,status:'inProgress',items:[],error:null};
        reply({turn});
        const item={id:randomUUID(),type:'agentMessage',phase:'final_answer',text:burst?'Answer '+prompt.at(-1):'Rundo bridge confirmed'};
        notify('turn/started',{turn});
        if(burst){
          // A real bridge deduplicates foreground states. It will not send
          // another running event just because the user echo arrives later.
          notify('thread/status/changed',{status:{type:'active',activeFlags:[]}});
          if(prompt.endsWith('0'))notify('warning',{turnId,message:'private warning'});
          if(prompt.endsWith('1')){
            const usage={inputTokens:9,cachedInputTokens:0,outputTokens:1,reasoningOutputTokens:0,totalTokens:10};
            notify('thread/tokenUsage/updated',{turnId,tokenUsage:{total:usage,last:usage,modelContextWindow:4096}});
          }
        }
        const user={id:randomUUID(),type:'userMessage',content:params.input,clientId:params.clientUserMessageId};
        notify('item/started',{turnId,item:user});
        notify('item/completed',{turnId,item:user});
        if(burst){
          const n=prompt.at(-1);
          if(n==='0')notify('error',{turnId,willRetry:true,error:{message:'private retry details',codexErrorInfo:'other'}});
          appendFileSync(log,'inserted-'+n+'\n');
          while(!existsSync(burst+'/release-'+n))await delay(10);
          notify('item/reasoning/textDelta',{turnId,itemId:'thought',delta:'private reasoning',contentIndex:0});
        }
        const finish=()=>{
          notify('item/started',{turnId,item:{...item,text:''}});
          notify('item/agentMessage/delta',{turnId,itemId:item.id,delta:item.text});
          notify('item/completed',{turnId,item});
          notify('turn/completed',{turn:{...turn,status:'completed',items:[user,item]}});
        };
        if(askCommand){
          await delay(140);
          afterPermission=finish;
          send({id:5050,method:'item/commandExecution/requestApproval',params:{
            threadId,turnId,itemId:randomUUID(),command:'echo synthetic-check',cwd,commandActions:[],
            reason:'synthetic private tool reason',availableDecisions:['accept','acceptForSession','decline','cancel'],
          }});
        }else finish();
        break;
      }
      default:send({id,error:{code:-32601,message:'unsupported synthetic method'}});
    }
  }
}
