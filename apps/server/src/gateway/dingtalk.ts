import {createHash} from 'node:crypto';
import {z} from 'zod';
import {dingTalkChat,dingTalkFrame,dingTalkTarget,dingTalkText,dingTalkTopic} from '@rundo/channels/dingtalk';
import type {Inbound} from '@rundo/protocol';
import {post,writeJson} from './channel-json.ts';
import {RuntimeStatusCardUrl} from './status-card-url.ts';

const id=z.string().regex(/^[A-Za-z0-9_.-]{2,96}$/);
export const RuntimeDingTalkRegistration=z.strictObject({
  installation:z.string().regex(/^[a-zA-Z0-9_-]{2,36}$/),clientId:id,clientSecret:z.string().regex(/^[\x21-\x7e]{16,256}$/),
  corpId:id,staffId:z.string().regex(/^[\x21-\x7e]{1,128}$/),
  direct:z.boolean().default(true),groups:z.array(dingTalkChat).max(32).default([]),
  groupNames:z.record(dingTalkChat,z.string().trim().min(1).max(32).regex(/^[^\p{C}\p{Zl}\p{Zp}]+$/u)).optional(),
  autoReply:z.enum(['status','answer']).default('status'),intakeReceipt:z.boolean().default(true),
  statusCardUrl:RuntimeStatusCardUrl.optional(),
}).refine(c=>(c.direct||c.groups.length>0)&&new Set(c.groups).size===c.groups.length&&
  Object.keys(c.groupNames??{}).every(key=>c.groups.includes(key))&&(c.direct||c.autoReply!=='answer'),{message:'钉钉需要明确的私聊或群聊登记，群里只回状态'});
type Config=z.infer<typeof RuntimeDingTalkRegistration>;
const base='https://api.dingtalk.com/v1.0';
const rejected=()=>Error('钉钉请求未确认');
export function dingTalkInstallation(c:Config){
  // Rotating a secret doesn't change the identity. A different owner or
  // application cannot inherit this installation by reusing its name.
  const digest=createHash('sha256').update(JSON.stringify([c.clientId,c.corpId,c.staffId])).digest('hex');
  return 'dingtalk-live-'+c.installation+'-'+digest;
}
export function dingTalkStreamUrl(result:unknown){
  const {endpoint,ticket}=z.object({endpoint:z.string().max(500),ticket:z.string().regex(/^[\x21-\x7e]{8,1024}$/)}).parse(result);
  const url=new URL(endpoint);
  if(url.protocol!=='wss:'||!url.hostname.endsWith('.dingtalk.com')||url.port||url.username||url.password||
    url.hash||url.search||!/^\/[a-zA-Z0-9/_-]+$/.test(url.pathname))throw rejected();
  url.searchParams.set('ticket',ticket);
  return url;
}

export function dingTalkSender(config:Config){
  const installation=dingTalkInstallation(config);
  const stillBound=(task:{installation:string;thread:string})=>
    task.installation===installation&&!!dingTalkTarget(config,task.thread);
  let cached:{value:string;until:number}|undefined,refreshing:Promise<string>|undefined;
  async function refresh(){
    const started=Date.now();
    const data=z.object({accessToken:z.string().regex(/^[\x21-\x7e]{8,2048}$/),expireIn:z.number().int().positive()})
      .safeParse(await post(base+'/oauth2/accessToken',{}, {appKey:config.clientId,appSecret:config.clientSecret}));
    if(!data.success)throw rejected();
    cached={value:data.data.accessToken,until:started+Math.min(7200,data.data.expireIn)*1000-60_000};
    return cached.value;
  }
  return {stillBound,async send(task:{installation:string;thread:string},text:string,allowed?:()=>Promise<boolean>){
    if(!stillBound(task))throw rejected();
    const {path,body}=dingTalkText(config,task.thread,text);
    const token=cached&&Date.now()<cached.until?cached.value:
      await (refreshing??=refresh().finally(()=>{refreshing=undefined;}));
    if(!stillBound(task)||allowed&&!await allowed())throw rejected();
    try{
      const receipt=z.object({processQueryKey:z.string().trim().min(1).max(512),
        invalidStaffIdList:z.array(z.unknown()).max(0).optional(),flowControlledStaffIdList:z.array(z.unknown()).max(0).optional(),
        code:z.never().optional(),errcode:z.literal(0).optional()}).safeParse(
          await post(base+path,{'x-acs-dingtalk-access-token':token},body));
      if(!receipt.success)throw rejected();
      // Acceptance by the API is not a read receipt.
      return receipt.data.processQueryKey;
    }catch{if(cached?.value===token)cached=undefined;throw rejected();}
  }};
}

/** Only start a network client after the production loopback listener is
 * bound. No webhook address, ticket, token or provider error is persisted. */
export function dingTalkStream(config:Config,receive:(input:Inbound)=>Promise<unknown>){
  const installation=dingTalkInstallation(config);
  let connected=false,started=false,failures=0;
  let retry:ReturnType<typeof setTimeout>|undefined,socket:import('ws').WebSocket|undefined;
  const stop=new AbortController(),inflight=new Set<Promise<void>>();
  async function connect(){
    if(stop.signal.aborted)return;
    try{
      const registration=await writeJson('POST',base+'/gateway/connections/open',{accept:'application/json'},
        {clientId:config.clientId,clientSecret:config.clientSecret,subscriptions:[{type:'CALLBACK',topic:dingTalkTopic}],ua:'rundo-node/1.0'},stop.signal);
      const url=dingTalkStreamUrl(registration);
      const {WebSocket}=await import('ws');
      if(stop.signal.aborted)return;
      const ws=socket=new WebSocket(url,{followRedirects:false,perMessageDeflate:false,maxPayload:65_536,handshakeTimeout:8000});
      let alive=true;
      const heartbeat=setInterval(()=>{
        if(!alive)return ws.terminate();
        if(ws.readyState===WebSocket.OPEN){alive=false;ws.ping();}
      },30_000);
      heartbeat.unref();
      ws.on('open',()=>{connected=true;failures=0;});
      ws.on('pong',()=>{alive=true;});
      ws.on('message',data=>{
        alive=true;
        if(stop.signal.aborted||ws!==socket)return;
        const frame=dingTalkFrame(config,installation,data.toString());
        if(!frame)return;
        if(frame.kind==='disconnect'){ws.terminate();return;}
        const respond=(body:string)=>{if(ws.readyState===WebSocket.OPEN)ws.send(body);};
        if(frame.kind!=='accepted'){respond(frame.reply);return;}
        if(inflight.size>=32){respond(frame.ack(500));return;}
        // Application ACK follows durable intake. Slow outbound notices and
        // Worker execution are independent of this protocol acknowledgement.
        const job=Promise.resolve().then(()=>receive(frame.event))
          .then(()=>respond(frame.ack()),()=>respond(frame.ack(500)))
          .catch(()=>{/* Disconnected. A duplicate event reuses its receipt. */})
          .finally(()=>inflight.delete(job));
        inflight.add(job);
      });
      ws.on('error',()=>ws.terminate());
      ws.on('close',()=>{
        clearInterval(heartbeat);
        if(socket===ws){socket=undefined;connected=false;reconnect();}
      });
    }catch{reconnect();}
  }
  function reconnect(){
    if(stop.signal.aborted)return;
    const delay=Math.min(30000,1000*2**Math.min(5,failures++));
    retry=setTimeout(()=>void connect(),delay+Math.floor(250*Math.random()));
    retry.unref();
  }
  return {start(){if(!started){started=true;void connect();}},
    connected:()=>connected&&!stop.signal.aborted,
    async close(){
      stop.abort();clearTimeout(retry);socket?.terminate();await Promise.all(inflight);
    }};
}
