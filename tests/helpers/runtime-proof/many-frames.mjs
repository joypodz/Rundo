// ACP v2 peer. The markers exercise the privacy boundary and must never be stored.
import {createInterface} from 'node:readline'
import {once} from 'node:events'
const send=packet=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...packet})+'\n')
const sessionId='frames'
const update=update=>send({method:'session/update',params:{sessionId,update}})
const visible=(text,messageId='answer')=>update({sessionUpdate:'agent_message_chunk',messageId,content:{type:'text',text}})
for await (const line of createInterface({input:process.stdin})){
  const {method,id,params}=JSON.parse(line)
  if(method==='initialize')send({id,result:{protocolVersion:2,info:{name:'frames',version:'1'},capabilities:{session:{}}}})
  else if(method==='session/new')send({id,result:{sessionId}})
  else if(method==='session/prompt'){
    const kind=params.prompt[0].text,messageId='first'
    send({id,result:{messageId}})
    update({sessionUpdate:'user_message',messageId})
    update({sessionUpdate:'state_update',state:'running',background:[]})
    update({sessionUpdate:'agent_thought_chunk',messageId:'not-public',content:{type:'text',text:'SYNTHETIC-THOUGHT-SECRET'}})
    update({sessionUpdate:'tool_call_update',toolCallId:'tool-key',kind:'read',status:'completed',rawOutput:{secret:'SYNTHETIC-TOOL-SECRET'}})
    if(kind==='tiny'){
      for(let i=0;i<2048;i++)if(!visible('片'))await once(process.stdout,'drain')
    }else if(kind==='bytes'){
      visible('开头')
      visible('文'.repeat(12000))
      visible('tail-after-limit')
    }else if(kind==='messages'){
      for(let i=0;i<150;i++)visible('X','part-'+i)
    }
    update({sessionUpdate:'state_update',state:'idle',stopReason:'end_turn',background:[]})
  }else send({id,error:{code:-32601,message:'unsupported'}})
}
