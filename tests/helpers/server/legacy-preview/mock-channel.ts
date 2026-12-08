import {createHmac,timingSafeEqual} from 'node:crypto';
import {z} from '../../../../apps/server/test-dependencies.ts';
import {MockChannelSource,type Principal} from '../../../../apps/server/test-dependencies.ts';
import type {ControlPlane} from './control-plane.ts';

const windowMs=300_000,limit=16_384;
const Event=z.strictObject({
  sender:z.literal('mock-sender'),
  thread:z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),
  id:z.uuid(),
  text:z.string().trim().min(1).max(12_000),
});
export class MockIngressError extends Error {
  readonly status:400|401|413;
  constructor(status:400|401|413,message:string){super(message);this.status=status;}
}

export function makeMockIngress(api:ControlPlane,secret:string,clock=Date.now){
  if(!/^[0-9a-f]{64}$/.test(secret))throw new Error('RUNDO_MOCK_CHANNEL_SECRET 必须是 64 位小写十六进制');
  const key=Buffer.from(secret,'hex');
  return (who:Principal,body:Uint8Array,timestamp:string,signature:string)=>{
    if(body.byteLength>limit)throw new MockIngressError(413,'模拟渠道消息过大');
    if(!/^[1-9][0-9]{0,15}$/.test(timestamp)||!Number.isSafeInteger(Number(timestamp))||
       Math.abs(clock()-Number(timestamp))>windowMs||!/^v1=[a-f0-9]{64}$/.test(signature))
      throw new MockIngressError(401,'模拟渠道签名无效或过期');
    const expected=createHmac('sha256',key).update('rundo/mock-channel/v1\n'+timestamp+'\n').update(body).digest();
    if(!timingSafeEqual(expected,Buffer.from(signature.slice(3),'hex')))
      throw new MockIngressError(401,'模拟渠道签名无效或过期');
    let event;
    try{event=Event.parse(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(body)));}
    catch{throw new MockIngressError(400,'模拟渠道消息格式无效');}
    // Never take tenant, actor or installation from an inbound event. This route also requires
    // preview authentication; it is not a public provider webhook or a substitute for one.
    const scope={tenant:who.tenant,...MockChannelSource};
    const result=api.receiveExternal(scope,who,{
      channel:scope.channel,installation:scope.installation,thread:event.thread,messageId:event.id,text:event.text,
    },(actor,source)=>actor.actor===who.actor&&source.installation===scope.installation);
    if(!result)throw new MockIngressError(401,'模拟渠道未授权');
    return {id:result.task.id,duplicate:result.duplicate};
  };
}
