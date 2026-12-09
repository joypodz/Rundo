import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {createServer,type RequestListener} from 'node:http';
import {createRequire} from 'node:module';
import test,{type TestContext} from 'node:test';

const {followTask}=createRequire(import.meta.url)('../../helpers/vscode-preview/task-follow.cjs');
const token='a'.repeat(64),id=randomUUID();
const emit=(seq:number,state:string)=>`id: ${seq}\nevent: task\ndata: ${JSON.stringify({seq,kind:'state',state,prompt:'do not expose'})}\n\n`;
async function fixture(t:TestContext,handler:RequestListener){
  const server=createServer(handler).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async()=>{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));});
  return (server.address() as {port:number}).port;
}

test('editor follows scoped local SSE and resumes after the last complete metadata row',async t=>{
  const paths:string[]=[];
  const initial=emit(1,'running'),final=emit(2,'succeeded');
  const port=await fixture(t,(req,res)=>{
    paths.push(req.url??'');
    if(req.headers.authorization!=='Bearer '+token)return res.writeHead(401).end();
    res.writeHead(200,{'content-type':'text/event-stream; charset=utf-8'});
    if(paths.length===1){
      res.write(initial.slice(0,18));return res.end(initial.slice(18)+final.slice(0,9));
    }
    res.end(final+'event: terminal\ndata: {"state":"succeeded"}\n\n');
  });
  const rows:unknown[]=[];
  assert.deepEqual(await followTask(id,token,{port,signal:AbortSignal.timeout(2500),onRow:(row:unknown)=>rows.push(row)}),
    {result:'terminal',cursor:2});
  assert.deepEqual(paths,[`/v1/tasks/${id}/events?cadence=live&after=0`,`/v1/tasks/${id}/events?cadence=live&after=1`]);
  assert.deepEqual(rows,[{seq:1,kind:'state',state:'running'},{seq:2,kind:'state',state:'succeeded'}]);
});

test('editor refuses gaps, unaudited terminal frames and redirects; abort closes the request',{timeout:5000},async t=>{
  const hits:string[]=[];
  let mode='gap';
  let signalClose!:()=>void;
  const connectionClosed=new Promise<void>(resolve=>{signalClose=resolve;});
  const port=await fixture(t,(req,res)=>{
    hits.push(req.url??'');
    if(mode==='redirect')return res.writeHead(302,{location:'/unexpected'}).end();
    res.writeHead(200,{'content-type':'text/event-stream'});
    if(mode==='gap')return res.end(emit(2,'running'));
    if(mode==='unsupported-terminal')return res.end('event: terminal\ndata: {"state":"succeeded"}\n\n');
    res.on('close',signalClose);
    res.write(emit(1,'running'));
  });
  const rows:unknown[]=[];
  const control=new AbortController();
  const run=(signal:AbortSignal,onRow=(row:unknown)=>{rows.push(row);})=>followTask(id,token,{port,signal,onRow});
  await assert.rejects(run(AbortSignal.timeout(1000)),/discontinuous/);
  assert.equal(rows.length,0);
  mode='unsupported-terminal';
  await assert.rejects(run(AbortSignal.timeout(1000)),/without its terminal state/);
  mode='redirect';
  await assert.rejects(run(AbortSignal.timeout(1000)),/unavailable/);
  assert.equal(hits.length,3);
  mode='stall';
  await assert.rejects(run(control.signal,row=>{rows.push(row);control.abort();}),/abort/i);
  await connectionClosed;
  assert.deepEqual(rows,[{seq:1,kind:'state',state:'running'}]);
});
