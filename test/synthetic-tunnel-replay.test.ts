import assert from 'node:assert/strict';
import {timingSafeEqual} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import test from 'node:test';
import {SyntheticTunnelReplay,type TunnelScope} from '../tests/helpers/tunnel/synthetic-tunnel-replay.ts';

const scope:TunnelScope={tenant:'synthetic-tenant',actor:'owner',nodeId:'fixture-node',leaseId:'fixture-lease'};

test('synthetic SSE replay rejects scopes, ahead cursors, replay gaps and old or conflicting writes',()=>{
  const replay=new SyntheticTunnelReplay(scope,100,80,2),now=110;
  assert.equal(replay.push(scope,now,2,'busy'),'gap');
  assert.equal(replay.push(scope,now,1,'command'),'invalid');
  assert.equal(replay.push(scope,now,1,'idle'),'accepted');
  assert.equal(replay.push(scope,now,1,'idle'),'duplicate');
  assert.equal(replay.push(scope,now,1,'busy'),'conflict');
  assert.deepEqual(replay.read({...scope,actor:'other'},now,0),{kind:'scope'});
  assert.equal(replay.push({...scope,leaseId:'old-lease'},now,2,'busy'),'scope');
  assert.deepEqual(replay.read(scope,now,3),{kind:'ahead'});
  assert.equal(replay.push(scope,now,2,'busy'),'accepted');
  assert.equal(replay.push(scope,now,3,'idle'),'accepted');
  assert.equal(replay.push(scope,now,1,'idle'),'stale');
  assert.deepEqual(replay.read(scope,now,0),{kind:'reset-required'});
  assert.deepEqual(replay.read(scope,now,1),{kind:'ok',frames:[{seq:2,status:'busy'},{seq:3,status:'idle'}],nextAfter:3});
  assert.deepEqual(replay.read(scope,109,3),{kind:'invalid'});
  assert.deepEqual(replay.read(scope,180,3),{kind:'expired'});
  assert.deepEqual(replay.read(scope,110,3),{kind:'expired'});
  assert.equal(replay.push(scope,180,4,'idle'),'expired');
});

test('isolated loopback POST and SSE replay demonstrate a scoped synthetic reconnect',async t=>{
  const replay=new SyntheticTunnelReplay(scope,100,180_000,3);
  const credential=Buffer.from('Bearer isolated-fixture-only');
  let now=102;
  const server=createServer(async(req,res)=>{
    const auth=Buffer.from(req.headers.authorization??'');
    if(auth.length!==credential.length||!timingSafeEqual(auth,credential)){
      res.writeHead(401).end();return;
    }
    const path=req.url;
    if(req.method==='POST'&&path==='/fixture/events'){
      let length=0;
      const parts:Buffer[]=[];
      for await(const raw of req){
        const chunk=Buffer.from(raw);
        length+=chunk.length;
        if(length>256){res.writeHead(413).end();return;}
        parts.push(chunk);
      }
      try{
        const value=JSON.parse(Buffer.concat(parts).toString('utf8'));
        if(Object.keys(value).sort().join(',')!=='seq,status'){res.writeHead(400).end();return;}
        const kind=replay.push(scope,now,value.seq,value.status);
        res.writeHead(kind==='accepted'||kind==='duplicate'?200:kind==='expired'?410:409).end(kind);
      }catch{res.writeHead(400).end();}
      return;
    }
    if(req.method==='GET'&&path==='/fixture/stream'){
      const after=req.headers['last-event-id']??'0';
      if(typeof after!=='string'||!/^(0|[1-9][0-9]{0,15})$/.test(after)){res.writeHead(400).end();return;}
      const projected=replay.read(scope,now,Number(after));
      if(projected.kind!=='ok'){res.writeHead(projected.kind==='expired'?410:409).end(projected.kind);return;}
      res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-store','x-accel-buffering':'no'});
      for(const row of projected.frames)res.write('id: '+row.seq+'\nevent: mock_status\ndata: '+JSON.stringify({status:row.status})+'\n\n');
      res.end();
      return;
    }
    res.writeHead(404).end();
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise<void>(done=>server.close(()=>done())));
  const origin='http://127.0.0.1:'+(server.address() as {port:number}).port;
  const auth=credential.toString();
  const post=(seq:number,status:string)=>fetch(origin+'/fixture/events',{method:'POST',
    headers:{authorization:auth,'content-type':'application/json'},body:JSON.stringify({seq,status}),signal:AbortSignal.timeout(2000)});
  const get=(last:string,authorization=auth)=>fetch(origin+'/fixture/stream',{
    headers:{authorization,'last-event-id':last},signal:AbortSignal.timeout(2000),
  });
  assert.equal((await get('0','Bearer wrong-fixture')).status,401);
  assert.equal(await (await post(1,'idle')).text(),'accepted');
  const first=await get('0');
  assert.match(first.headers.get('content-type')!,/text\/event-stream/);
  assert.match(await first.text(),/id: 1\nevent: mock_status\ndata: {"status":"idle"}/);
  assert.equal(await (await post(2,'busy')).text(),'accepted');
  assert.equal(await (await post(2,'busy')).text(),'duplicate');
  const second=await (await get('1')).text();
  assert.equal(second,'id: 2\nevent: mock_status\ndata: {"status":"busy"}\n\n');
  assert.equal((await get('10')).status,409);
  assert.equal((await get('01')).status,400);
  now=180_100;
  assert.equal((await get('2')).status,410);
});
