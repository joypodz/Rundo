import {once} from 'node:events';
import {createServer} from 'node:http';
import {expect,it} from 'vitest';
import {daemonRuntimeStatus} from '../../apps/cli/src/daemon/runtime-bridge.ts';
import {daemonFrame} from '../../apps/cli/src/daemon/unix-ipc.ts';

const task='acbdba01-993d-4e65-912c-d2f98f00f111',token='ab'.repeat(32);

it('parses only exact authenticated status frames',()=>{
  const frame=(value:object)=>Buffer.from(JSON.stringify(value)+'\n');
  const expected=Buffer.from(token);
  expect(daemonFrame(frame({op:'task-status',token,id:task}),expected)).toEqual({op:'task-status',id:task});
  expect(daemonFrame(frame({op:'task-cancel',token,id:task}),expected)).toEqual({op:'task-cancel',id:task});
  expect(daemonFrame(frame({op:'task-status',token,id:task,host:'example.test'}),expected)).toBeUndefined();
  expect(daemonFrame(frame({op:'task-status',token:'cd'.repeat(32),id:task}),expected)).toBeUndefined();
  expect(daemonFrame(frame({op:'task-status',token,id:'../../healthz'}),expected)).toBeUndefined();
});

it('queries a fixed owner-only loopback route and strips extra result fields',async()=>{
  let redirect=false,oversized=false;
  const requests:Array<{url?:string;auth?:string;method?:string}>=[];
  const server=createServer((request,response)=>{
    requests.push({url:request.url,auth:request.headers.authorization,method:request.method});
    if(redirect){response.writeHead(302,{location:'/secret'});response.end();return;}
    response.setHeader('content-type','application/json');
    const cancellationRequested=request.method==='POST';
    response.end(JSON.stringify({task:{id:task,state:cancellationRequested?'cancel_requested':'running',
      cancellationRequested,secret:oversized?'x'.repeat(4096):'not returned'}}));
  });
  try{
    const ready=once(server,'listening');
    server.listen({port:0,host:'127.0.0.1'});
    await ready;
    const bound=server.address();
    if(!bound||typeof bound==='string')throw new Error('missing test listener');
    const bridge=daemonRuntimeStatus(String(bound.port),token)!;
    expect(await bridge(task)).toEqual({id:task,state:'running',cancellationRequested:false});
    expect(await bridge('../')).toBeUndefined();
    expect(await bridge(task,'cancel')).toEqual({id:task,state:'cancel_requested',cancellationRequested:true});
    oversized=true;expect(await bridge(task)).toBeUndefined();
    // An oversized cancellation acknowledgement is uncertain, not permission to send it twice.
    expect(await bridge(task,'cancel')).toBeUndefined();
    redirect=true;expect(await bridge(task)).toBeUndefined();
    expect(requests).toEqual([
      {url:'/v1/runtime/tasks/'+task+'/status',auth:'Bearer rundo-owner-'+token,method:'GET'},
      {url:'/v1/runtime/tasks/'+task+'/cancel?view=status',auth:'Bearer rundo-owner-'+token,method:'POST'},
      {url:'/v1/runtime/tasks/'+task+'/status',auth:'Bearer rundo-owner-'+token,method:'GET'},
      {url:'/v1/runtime/tasks/'+task+'/cancel?view=status',auth:'Bearer rundo-owner-'+token,method:'POST'},
      {url:'/v1/runtime/tasks/'+task+'/status',auth:'Bearer rundo-owner-'+token,method:'GET'},
    ]);
  }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));}
});

it('submits only bounded text with the caller request ID and leaves the task pending owner approval',async()=>{
  const server=createServer(async(request,response)=>{
    expect(request.method).toBe('POST');
    expect(request.url).toBe('/v1/runtime/tasks');
    expect(request.headers.authorization).toBe('Bearer rundo-owner-'+token);
    const chunks:Buffer[]=[];
    for await(const chunk of request)chunks.push(Buffer.from(chunk));
    const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    expect(body).toEqual({messageId:task,text:'synthetic task\n'});
    response.writeHead(201,{'content-type':'application/json'});
    response.end(JSON.stringify({task:{id:task,state:'queued',cancellationRequested:false}}));
  });
  try{
    const ready=once(server,'listening');
    server.listen({port:0,host:'127.0.0.1'});
    await ready;
    const bound=server.address();
    if(!bound||typeof bound==='string')throw new Error('missing test listener');
    const bridge=daemonRuntimeStatus(String(bound.port),token)!;
    expect(await bridge(task,'submit','x'.repeat(12_001))).toBeUndefined();
    expect(await bridge(task,'submit','bad\u0000')).toBeUndefined();
    expect(await bridge(task,'submit','synthetic task\n')).toEqual({id:task,state:'queued',cancellationRequested:false});
    const frame=Buffer.from(JSON.stringify({op:'task-submit',token,id:task,text:'synthetic task\n'})+'\n');
    expect(daemonFrame(frame,Buffer.from(token))).toEqual({op:'task-submit',id:task,text:'synthetic task\n'});
  }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));}
});

it('matches the fixed device launch receipt to its exact grant and never replays an uncertain approval',async()=>{
  const {daemonRuntimeLaunch}=await import('../../apps/cli/src/daemon/runtime-bridge.ts');
  const grant={approvalId:'e60236d8-b2a0-4730-a508-c5b4bad18055',actionDigest:'1'.repeat(64)};
  const approval={id:grant.approvalId,actionDigest:grant.actionDigest,state:'approved'};
  const row={id:task,state:'queued',cancellationRequested:false,approval};
  const replies=[row,{...row,id:grant.approvalId},{...row,approval:{...approval,id:task}},
    {...row,approval:{...approval,actionDigest:'2'.repeat(64)}},{...row,approval:{...approval,state:'pending'}},
    {...row,excess:'x'.repeat(4096)},{...row,state:'cancelled',cancellationRequested:true}];
  let requests=0;
  const server=createServer(async(req,res)=>{
    expect(req.method).toBe('POST');expect(req.url).toBe('/v1/runtime/tasks/'+task+'/approval?view=launch-receipt');
    expect(req.headers.authorization).toBe('Bearer rundo-owner-'+token);
    const bytes:Buffer[]=[];for await(const c of req)bytes.push(Buffer.from(c));
    expect(JSON.parse(Buffer.concat(bytes).toString())).toEqual({...grant,decision:'approve'});
    const result=replies[requests++];
    res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({task:result}));
  });
  try{
    const ready=once(server,'listening');server.listen(0,'127.0.0.1');await ready;
    const bound=server.address();if(!bound||typeof bound==='string')throw Error('missing fixture port');
    const launch=daemonRuntimeLaunch(String(bound.port),token);
    for(const [index,outcome] of ['accepted',undefined,undefined,undefined,undefined,undefined,'refused'].entries()){
      expect(await launch(task,grant)).toBe(outcome);expect(requests).toBe(index+1);
    }
  }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));}
});
