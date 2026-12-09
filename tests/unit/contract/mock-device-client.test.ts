import assert from 'node:assert/strict';
import test from 'node:test';
import {MockDevices} from '../../helpers/server/data/index.ts';
import type {MockDeviceRequest} from '../../helpers/protocol/preview.ts';
import {flushMockDevice} from '../../helpers/cli/legacy-preview/commands/mock-device.ts';

const owner={tenant:'t',actor:'a'};
const noWait=async()=>{};
const pending=['idle','busy','idle'] as const;

test('Mock device reconnects with the same registration and only replays uncommitted state',async t=>{
  const db=new MockDevices(':memory:',()=>1);
  t.after(()=>db.close());
  let opened=0,closed=0;
  const requests:MockDeviceRequest[]=[];
  const result=await flushMockDevice('terminal-fixture',pending,async()=>{
    const generation=++opened;
    return {
      exchange:async request=>{
        requests.push(request);
        if(generation===3&&request.op==='status'&&request.seq===2)throw new Error('disconnected before delivery');
        const result=db.request(owner,request);
        if((generation===1&&request.op==='register')||(generation===2&&request.op==='status'))
          throw new Error('confirmation dropped after commit');
        return result;
      },
      close:()=>{closed++;},
    };
  },noWait);
  assert.deepEqual(result,{nodeId:'terminal-fixture',acknowledged:3,mockOnly:true});
  assert.equal(opened,4);
  assert.equal(closed,4);
  assert.deepEqual(requests.map(r=>r.op),['register','register','status','resume','status','resume','status','status']);
  assert.deepEqual(requests[0],requests[1]);
  assert.deepEqual(requests.filter(r=>r.op==='resume').map(r=>r.after),[0,1]);
  assert.deepEqual(requests.filter(r=>r.op==='status').map(r=>r.seq),[1,2,2,3]);
});

test('Mock device stops on conflicting replay or lease expiry without creating a new lease',async t=>{
  for(const fail of ['foreign','expired'] as const){
    let now=1,opened=0;
    const db=new MockDevices(':memory:',()=>now);
    t.after(()=>db.close());
    const ops:string[]=[];
    await assert.rejects(flushMockDevice('terminal-fixture',pending,async()=>{
      ++opened;
      return {
        exchange:async request=>{
          ops.push(request.op);
          if(request.op==='status'){
            if(fail==='expired')now+=180_001;
            else db.request(owner,{...request,state:'busy'});
            throw new Error('late response');
          }
          try{return db.request(owner,request);}
          catch{return {v:1,error:'offline'};}
        },
        close:()=>{},
      };
    },noWait),/不能安全续传/);
    assert.equal(opened,2);
    assert.deepEqual(ops,['register','status','resume']);
  }
});

test('Mock device bounds its offline buffer and amount of reconnect work',async()=>{
  let attempts=0;
  const open=async()=>{attempts++;throw new Error('temporarily disconnected');};
  await assert.rejects(flushMockDevice('node',Array(65).fill('idle'),open,noWait),/1 至 64/);
  assert.equal(attempts,0);
  await assert.rejects(flushMockDevice('node',pending,open,noWait),/未确认状态/);
  assert.equal(attempts,8);
});

test('finite 50 ms Mock batches resume only exact entire commits with the same lease',async t=>{
  const db=new MockDevices(':memory:',()=>1);t.after(()=>db.close());
  const submitted:MockDeviceRequest[]=[],pauses:number[]=[];
  const states=Array.from({length:25},(_,i)=>i%2?'busy' as const:'idle' as const);
  let connections=0,successfulBatches=0;
  const result=await flushMockDevice('batched-fixture',states,async()=>{
    connections++;
    return {exchange:async request=>{
      submitted.push(request);
      const value=db.request(owner,request);
      if(request.op==='status_batch'&&++successfulBatches===1)throw Error('lost batched acknowledgement');
      return value;
    },close(){}};
  },async n=>{pauses.push(n);},true);
  assert.equal(connections,2);
  assert.equal(result.acknowledged,25);
  assert.deepEqual(pauses,[50,100,50,50]);
  assert.deepEqual(submitted.map(r=>r.op),['register','status_batch','resume','status_batch','status_batch']);
  assert.deepEqual(submitted.filter(r=>r.op==='status_batch').map(r=>r.entries.map(e=>e.seq)),
    [states.slice(0,12).map((_,i)=>i+1),states.slice(12,24).map((_,i)=>i+13),[25]]);
});

test('partial batch recovery fails closed without a new lease or resend',async t=>{
  const db=new MockDevices(':memory:',()=>1);t.after(()=>db.close());
  const ops:string[]=[];
  await assert.rejects(flushMockDevice('batched-fixture',pending,async()=>({
    exchange:async request=>{
      ops.push(request.op);
      if(request.op==='status_batch'){
        const {entries,...scope}=request;
        db.request(owner,{...scope,op:'status',...entries[0]!});
        throw Error('partial fixture only');
      }
      return db.request(owner,request);
    },close(){},
  }),noWait,true),/不能安全续传/);
  assert.deepEqual(ops,['register','status_batch','resume']);
});
