import {createInterface} from 'node:readline'
import {appendFileSync} from 'node:fs'
import {turns,literal,tricky,broken} from './dialogue.mjs'
const [dir]=process.argv.slice(2),sessionId='dialogue-'+process.pid
const replies=new Map([...turns,[literal,tricky],['核对不完整的例子。',broken]])
const send=body=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...body})+'\n')
const update=update=>send({method:'session/update',params:{sessionId,update}})
for await(const line of createInterface({input:process.stdin})){
  const {method,id,params}=JSON.parse(line)
  if(method==='initialize')send({id,result:{protocolVersion:2,info:{name:'dialogue',version:'1'},capabilities:{session:{}}}})
  else if(method==='session/new')send({id,result:{sessionId}})
  else if(method==='session/prompt'){
    const prompt=params.prompt[0].text,text=replies.get(prompt)
    if(!text)throw Error('no matching synthetic reply')
    appendFileSync(dir+'/wire',JSON.stringify({what:prompt})+'\n')
    send({id,result:{messageId:'opening'}})
    update({sessionUpdate:'user_message',messageId:'opening'})
    update({sessionUpdate:'state_update',state:'running',background:[]})
    update({sessionUpdate:'agent_message_chunk',messageId:'visible',content:{type:'text',text}})
    update({sessionUpdate:'state_update',state:'idle',stopReason:'end_turn',background:[]})
  }else send({id,error:{code:-32601,message:'unsupported'}})
}
