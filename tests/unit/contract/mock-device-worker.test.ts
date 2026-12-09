import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {Ledger,MockDevices} from '../../helpers/server/data/index.ts';
import {watchMockDevice} from '../../helpers/cli/legacy-preview/commands/mock-device-worker.ts';
import type {MockDeviceRequest} from '../../helpers/protocol/preview.ts';

for(const withdrawn of [false,true])test('finite Mock device worker '+(withdrawn?'observes withdrawal':'resumes the same checkpoint after loss'),async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-mock-worker-')),file=join(dir,'fixture.sqlite');
  let now=1000,opens=0,offerId:string|undefined,missingAck=true;
  const db=new Ledger(file,()=>now),devices=new MockDevices(file,()=>now),who={tenant:'test',actor:'owner'},nodeId='fixture-node';
  t.after(async()=>{devices.close();db.close();await rm(dir,{recursive:true,force:true});});
  const task=db.receive(who,{channel:'web',installation:'preview',thread:'relay',
    messageId:randomUUID(),text:'private fixture input'},'preview-mock').task;
  const checkpoints:Array<{seq:number;checkpoint:string}>=[],leases:string[]=[];
  const result=await watchMockDevice(nodeId,5,{
    now:()=>now,pause:async ms=>{now+=ms;},
    open:async()=>{
      opens++;
      return {close(){},async exchange(frame:MockDeviceRequest){
        const result=devices.request(who,frame);
        if(frame.op==='register')leases.push(result.leaseId!);
        if(frame.op==='status'&&!offerId)
          offerId=devices.offer(who,{v:1,nodeId,taskId:task.id,requestId:randomUUID()}).id;
        if(frame.op==='offer_report'){
          checkpoints.push({seq:frame.seq,checkpoint:frame.checkpoint});
          if(frame.checkpoint==='started'&&withdrawn)db.flagCancel(who,task.id);
          if(missingAck){missingAck=false;throw Error('lost after commit');}
        }
        return result;
      }};
    },
  });
  assert.equal(opens,2);
  assert.equal(leases.length,1);
  const state=withdrawn?'withdrawn':'finished';
  assert.deepEqual(result,{nodeId,offerId,state,mockOnly:true});
  assert.deepEqual(checkpoints,[{seq:1,checkpoint:'started'},{seq:1,checkpoint:'started'},{seq:2,checkpoint:state}]);
  assert.deepEqual(devices.offerEvents(who,offerId!),[{seq:1,checkpoint:'started'},{seq:2,checkpoint:state}]);
  assert.equal(db.get(who,task.id)?.state,withdrawn?'cancelled':'queued');
  assert.doesNotMatch(JSON.stringify(result),/private fixture input/);
});
