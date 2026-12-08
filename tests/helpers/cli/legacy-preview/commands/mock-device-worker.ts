import {randomUUID} from 'node:crypto';
import {MockDeviceReply,MockDeviceRequest} from '../../../../../packages/protocol/src/preview.ts';

type Link={exchange(message:MockDeviceRequest):Promise<unknown>;close():void};
type Control={open:()=>Promise<Link>;pause:(ms:number)=>Promise<unknown>;now:()=>number};
type Plan={seq:1|2;checkpoint:'started'|'finished'|'withdrawn'};
class ProtocolFault extends Error {}
class Retry extends Error {}
const bad=()=>new ProtocolFault('模拟设备指派未确认，未启动实际任务。');

export async function watchMockDevice(nodeId:string,seconds:number,control:Control){
  if(!/^[a-z0-9][a-z0-9-]{0,62}$/.test(nodeId)||!Number.isInteger(seconds)||seconds<1||seconds>30)throw bad();
  const base={v:1 as const,nodeId},end=control.now()+seconds*1000;
  const requestId=randomUUID();
  let leaseId:string|undefined,offerId:string|undefined,idle=false,acknowledged=false,started=false,plan:Plan|undefined;
  for(let retries=0;retries<6&&control.now()<end;retries++){
    let link:Link|undefined;
    try{
      link=await control.open();
      const send=async(request:MockDeviceRequest)=>{
        const reply=await link!.exchange(request);
        const error=MockDeviceReply.error.safeParse(reply);
        if(error.success){
          if(error.data.error==='unavailable')throw new Retry();
          if(error.data.error==='offer_unavailable')return undefined;
          throw bad();
        }
        return reply;
      };
      if(!leaseId){
        const registered=MockDeviceReply.register.safeParse(await send({...base,op:'register',requestId}));
        if(!registered.success)throw bad();
        leaseId=registered.data.leaseId;
      }else{
        const snap=MockDeviceReply.snapshot.safeParse(await send({...base,leaseId,op:'snapshot'}));
        if(!snap.success||snap.data.nextAfter>1||
          (snap.data.nextAfter===1?snap.data.state!=='idle':idle||snap.data.state!==null))throw bad();
      }
      const scope={...base,leaseId};
      if(!idle){
        const status=MockDeviceReply.status.safeParse(await send({...scope,op:'status',seq:1,state:'idle'}));
        if(!status.success||status.data.ack!==1)throw bad();
        idle=true;
      }
      while(!offerId&&control.now()<end){
        const result=MockDeviceReply.offers.safeParse(await send({...scope,op:'offers'}));
        if(!result.success)throw bad();
        offerId=result.data.offers[0]?.id;
        if(!offerId)await control.pause(250);
      }
      if(!offerId)return {nodeId,state:'idle',mockOnly:true as const};
      const bound={...scope,offerId};
      if(!acknowledged){
        const receipt=MockDeviceReply.offerAck.safeParse(await send({...bound,op:'offer_ack'}));
        if(!receipt.success||receipt.data.offerId!==offerId)throw bad();
        acknowledged=true;
      }
      while(control.now()<end){
        if(!plan){
          const status=MockDeviceReply.offerState.safeParse(await send({...bound,op:'offer_state'}));
          if(!status.success||status.data.offerId!==offerId||status.data.state==='offered')throw bad();
          plan={seq:started?2:1,checkpoint:status.data.state==='withdrawn'?'withdrawn':started?'finished':'started'};
        }
        // Keep exactly this checkpoint through a lost acknowledgement; never reinterpret or advance its sequence.
        const reported=await send({...bound,op:'offer_report',...plan});
        if(reported===undefined){
          const status=MockDeviceReply.offerState.safeParse(await send({...bound,op:'offer_state'}));
          if(!status.success||status.data.state!=='withdrawn'||status.data.offerId!==offerId||plan.checkpoint==='withdrawn')throw bad();
          plan={seq:plan.seq,checkpoint:'withdrawn'};
          continue;
        }
        const ack=MockDeviceReply.offerReport.safeParse(reported);
        if(!ack.success||ack.data.offerId!==offerId||ack.data.ack!==plan.seq)throw bad();
        if(plan.checkpoint!=='started')return {nodeId,offerId,state:plan.checkpoint,mockOnly:true as const};
        started=true;plan=undefined;
      }
    }catch(error){
      if(error instanceof ProtocolFault)throw error;
      if(retries<5&&control.now()<end)await control.pause(100);
    }finally{link?.close();}
  }
  if(!offerId&&idle)return {nodeId,state:'idle',mockOnly:true as const};
  throw bad();
}
