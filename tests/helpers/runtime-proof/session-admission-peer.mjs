import {createInterface} from 'node:readline'
import {appendFileSync} from 'node:fs'
import {discover} from './session-client.mjs'
const [file,phase]=process.argv.slice(2)
const note=value=>appendFileSync(file,value+'\n')
const send=value=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...value})+'\n')
const sessionId='admission'
const update=update=>send({method:'session/update',params:{sessionId,update}})
for await(const line of createInterface({input:process.stdin})){
  const {id,method,params}=JSON.parse(line)
  if(method==='initialize'){
    note('opened')
    send({id,result:{protocolVersion:2,info:{name:'fixture',version:'1'},capabilities:{session:{}}}})
  }else if(method==='session/new'){
    if(phase==='direct'){
      if(params.mcpServers.length)throw Error('unexpected capability')
    }else await discover(params.mcpServers,phase)
    note('new')
    send({id,result:{sessionId}})
  }else if(method==='session/prompt'){
    note('prompt')
    send({id,result:{messageId:'first'}})
    update({sessionUpdate:'user_message',messageId:'first'})
    update({sessionUpdate:'state_update',state:'running',background:[]})
    update({sessionUpdate:'agent_message_chunk',messageId:'response',content:{type:'text',text:'fixture'}})
    update({sessionUpdate:'state_update',state:'idle',stopReason:'end_turn',background:[]})
  }else send({id,error:{code:-32601,message:'unused'}})
}
