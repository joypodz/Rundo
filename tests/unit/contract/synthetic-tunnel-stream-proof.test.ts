import assert from 'node:assert/strict';
import test from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {startSyntheticTunnelStream} from '../../../scripts/fixtures/synthetic-tunnel-stream.ts';

function openReader(response:Response){
  assert.equal(response.status,200);
  assert.equal(response.headers.get('content-type'),'text/event-stream');
  assert.equal(response.headers.get('cache-control'),'no-store');
  assert.equal(response.headers.get('x-accel-buffering'),'no');
  const reader=response.body!.getReader(),decoder=new TextDecoder();
  let buffered='';
  return {
    async next(){
      for(;;){
        const split=buffered.indexOf('\n\n');
        if(split>=0){
          const frame=buffered.slice(0,split);
          buffered=buffered.slice(split+2);
          return frame;
        }
        const {done,value}=await reader.read();
        if(done){assert.equal(buffered,'');return null;}
        buffered+=decoder.decode(value,{stream:true});
        assert.ok(buffered.length<4096);
      }
    },
    close:()=>reader.cancel(),
  };
}

test('opt-in synthetic loopback SSE remains open, resumes by Last-Event-ID and closes when its lease expires',
  {timeout:6000},async t=>{
    const app=await startSyntheticTunnelStream();
    t.after(app.close);
    const url=app.origin+'/fixture/stream/'+app.leaseId;
    const postUrl=app.origin+'/fixture/events/'+app.leaseId;
    const gets=(after:string,override?:Record<string,string>,target=url)=>fetch(target,{
      headers:{authorization:app.authorization,'last-event-id':after,...override},
      redirect:'error',signal:AbortSignal.timeout(2500),
    });
    const posts=(seq:number,status:string)=>fetch(postUrl,{
      method:'POST',headers:{authorization:app.authorization,'content-type':'application/json'},
      body:JSON.stringify({seq,status}),redirect:'error',signal:AbortSignal.timeout(2500),
    });
    assert.equal((await gets('0',{authorization:'Bearer wrong'})).status,401);
    assert.equal((await gets('0',{'x-forwarded-for':'203.0.113.11'})).status,403);
    assert.equal((await gets('0',{},url+'-other')).status,404);
    assert.equal((await gets('01')).status,400);
    assert.equal((await fetch(postUrl,{method:'POST',
      headers:{authorization:app.authorization,'content-type':'application/json'},
      body:'x'.repeat(app.maxBody+1),signal:AbortSignal.timeout(1500),
    })).status,413);
    assert.equal((await fetch(postUrl,{method:'POST',
      headers:{authorization:app.authorization,'content-type':'application/json'},
      body:JSON.stringify({seq:1,status:'idle',unexpected:'synthetic forbidden field'}),signal:AbortSignal.timeout(1500),
    })).status,400);
    const first=openReader(await gets('0'));
    assert.equal(await first.next(),': fixture-ready');
    const waiting=first.next();
    assert.equal(await (await posts(1,'busy')).text(),'accepted');
    assert.equal(await waiting,'id: 1\nevent: mock_status\ndata: {"status":"busy"}');

    const second=openReader(await gets('1'));
    assert.equal(await second.next(),': fixture-ready');
    assert.equal(app.active(),app.maxClients);
    assert.equal((await gets('1')).status,429);
    await second.close();
    await first.close();
    await waitForNoMembers(app.active);

    assert.equal(await (await posts(2,'idle')).text(),'accepted');
    const resumed=openReader(await gets('1'));
    assert.equal(await resumed.next(),': fixture-ready');
    assert.equal(await resumed.next(),'id: 2\nevent: mock_status\ndata: {"status":"idle"}');
    assert.equal(await (await posts(2,'idle')).text(),'duplicate');
    assert.equal(await (await posts(3,'busy')).text(),'accepted');
    assert.equal(await resumed.next(),'id: 3\nevent: mock_status\ndata: {"status":"busy"}');
    assert.equal(await (await posts(4,'idle')).text(),'accepted');
    assert.equal(await resumed.next(),'id: 4\nevent: mock_status\ndata: {"status":"idle"}');
    const stale=await gets('0');
    assert.equal(stale.status,409);
    assert.equal(await stale.text(),'reset-required');

    app.expire();
    assert.equal(await resumed.next(),'event: closed\ndata: {"reason":"expired"}');
    assert.equal(await resumed.next(),null);
    assert.equal((await gets('4')).status,410);
    assert.equal((await posts(5,'idle')).status,410);
    assert.equal(app.active(),0);
  });

async function waitForNoMembers(active:()=>number){
  for(let attempt=0;attempt<25;attempt++){
    if(active()===0)return;
    await delay(20);
  }
  assert.equal(active(),0);
}
