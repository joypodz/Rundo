// Deterministic ACP v2 peer. It has no tools or external network.
import {createInterface} from 'node:readline'
import {existsSync,appendFileSync} from 'node:fs'
import {setTimeout as delay} from 'node:timers/promises'
const [dir]=process.argv.slice(2)
const note=what=>appendFileSync(dir+'/wire',JSON.stringify({what,at:performance.timeOrigin+performance.now()})+'\n')
const send=x=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...x})+'\n')
const sessionId='fake-'+process.pid
const update=update=>send({method:'session/update',params:{sessionId,update}})
const idle=stopReason=>update({sessionUpdate:'state_update',state:'idle',stopReason,background:[]})
let turn,count=0
for await(const line of createInterface({input:process.stdin})){
  const {method,id,params}=JSON.parse(line)
  if(method==='initialize')send({id,result:{protocolVersion:2,info:{name:'synthetic',version:'1'},capabilities:{session:{}}}})
  else if(method==='session/new'){
    if(existsSync(dir+'/hold')){
      note('barrier')
      while(!existsSync(dir+'/release'))await delay(5)
      note('released')
    }
    send({id,result:{sessionId}})
  }else if(method==='session/prompt'){
    turn=params.prompt[0].text
    const messageId=++count===1?'opening':'next-'+count
    note('prompt-'+turn)
    send({id,result:{messageId}})
    update({sessionUpdate:'user_message',messageId})
    update({sessionUpdate:'state_update',state:'running',background:[]})
    if(/发票导出|登录改版|增加日期|客户对账/.test(turn)){
      const project=turn.includes('登录改版')?'login':turn.includes('客户对账')?'account':'invoice'
      const subject=count===1?project:project+'-'+count
      note('routed-'+subject+'-'+sessionId)
      const stream=count===2&&existsSync(dir+'/stream-supplement')
      if(stream)update({sessionUpdate:'agent_message_chunk',messageId:'answer-'+count,content:{type:'text',text:'日期筛选'}})
      const timer=setInterval(()=>{
        if(!existsSync(dir+'/release-'+subject))return
        clearInterval(timer)
        const text=subject==='login'?'已整理登录页改版清单。':subject==='invoice'?'已生成发票导出样表。':
          subject==='account'?'已列出待核对的客户。':count===2?(stream?'':'日期筛选')+'已加入导出条件。':'已按月份汇总导出金额。'
        update({sessionUpdate:'agent_message_chunk',messageId:'answer-'+count,content:{type:'text',text}})
        idle('end_turn')
      },5)
      timer.unref()
      continue
    }
    if(/^Burst-[0-9]$/.test(turn)){
      const index=turn.at(-1)
      const timer=setInterval(()=>{
        if(!existsSync(dir+'/release-'+index))return
        clearInterval(timer)
        if(existsSync(dir+'/private-frames')){
          update({sessionUpdate:'agent_thought_chunk',messageId:'not-public',content:{type:'text',text:'SYNTHETIC-THOUGHT-SECRET'}})
          update({sessionUpdate:'tool_call_update',toolCallId:'tool-key',kind:'read',status:'completed',rawOutput:{secret:'SYNTHETIC-TOOL-SECRET'}})
        }
        note('answer-'+index)
        update({sessionUpdate:'agent_message_chunk',messageId:'visible',content:{type:'text',text:'回复 '+index}})
        idle('end_turn')
      },5)
      timer.unref()
      continue
    }
    if(turn==='进度演练'){
      const piece=(messageId,text)=>update({sessionUpdate:'agent_message_chunk',messageId,content:{type:'text',text}})
      for(let i=1;i<=104;i++)piece('part-'+i,'第'+i+'项已核对。\n')
      piece('tail','还在整理')
      let next=false
      const timer=setInterval(()=>{
        if(!next&&existsSync(dir+'/more')){
          next=true;piece('tail','剩余细节。')
        }
        if(existsSync(dir+'/finish')){
          clearInterval(timer);piece('tail','现在可以核对了。');idle('end_turn')
        }
      },20)
      timer.unref()
      continue
    }
    if(turn==='阅读演练'){
      const visible=text=>update({sessionUpdate:'agent_message_chunk',messageId:'reading',content:{type:'text',text}})
      visible(Array.from({length:80},(_,i)=>'第 '+(i+1)+' 节 · 请核对里程碑及负责人。\n').join(''))
      const waitFor=(marker,callback)=>{
        const timer=setInterval(()=>{
          if(existsSync(dir+'/'+marker)){clearInterval(timer);callback()}
        },20)
        timer.unref()
      }
      waitFor('next',()=>{
        visible('更新到了第二段。\n')
        waitFor('finish',()=>{visible('全部段落已提交。');idle('end_turn')})
      })
      continue
    }
    const review=turn==='整理本周要核对的里程碑。'
    update({sessionUpdate:'agent_message_chunk',messageId:'visible',content:{type:'text',
      text:review?'本周有两项安排待确认。\n\n周三 · 核对设计稿，确认移动端的交付范围。\n周五 · 复查试用反馈，再决定是否扩大试用。':'synthetic'}})
    if(turn==='B'||review)idle('end_turn')
  }else if(method==='session/cancel'){note('cancel-'+turn);idle('cancelled')}
  else send({id,error:{code:-32601,message:'synthetic unsupported method'}})
}
