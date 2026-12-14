import {EventEmitter} from 'node:events';
import {dingTalkTopic} from '../../packages/channels/src/ingress/dingtalk.ts';

export const dingConfig={clientId:'dingTestFixture',clientSecret:'synthetic-no-credential',corpId:'dingTenant',
  staffId:'staff-owner',installation:'example',direct:true,groups:['cidTeam==','cidRelease=='],
  autoReply:'answer' as const,intakeReceipt:true};
export const callback=(n:number,group=false,override:object={})=>JSON.stringify({type:'CALLBACK',
  headers:{topic:dingTalkTopic,messageId:'push-'+n},data:JSON.stringify({
    conversationId:group?dingConfig.groups[0]:'cidPrivate==',conversationType:group?'2':'1',
    robotCode:dingConfig.clientId,chatbotCorpId:dingConfig.corpId,senderCorpId:dingConfig.corpId,
    senderStaffId:dingConfig.staffId,chatbotUserId:'robot',senderId:'person',senderNick:'do-not-copy',
    msgId:'msg'+n+'==',isInAtList:group,msgtype:'text',text:{content:'Burst-'+n},
    sessionWebhook:'https://oapi.dingtalk.com/robot/sendBySession?session=never-store',...override,
  })});
export class TestStream extends EventEmitter{
  static OPEN=1;
  static current:TestStream|undefined;
  readyState=1;
  url:string;
  sent:string[]=[];
  constructor(url:URL){
    super();this.url=url.href;
    TestStream.current=this;
    queueMicrotask(()=>this.emit('open'));
  }
  push(raw:string){this.emit('message',Buffer.from(raw));}
  send(body:string){this.sent.push(body);}
  ping(){this.emit('pong');}
  terminate(){if(this.readyState===1){this.readyState=3;this.emit('close');}}
}
