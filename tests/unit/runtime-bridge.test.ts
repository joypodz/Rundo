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
  let redirect=false;
  const requests:Array<{url?:string;auth?:string;method?:string}>=[];
  const server=createServer((request,response)=>{
    requests.push({url:request.url,auth:request.headers.authorization,method:request.method});
    if(redirect){response.writeHead(302,{location:'/secret'});response.end();return;}
    response.setHeader('content-type','application/json');
    const cancellationRequested=request.method==='POST';
    response.end(JSON.stringify({task:{id:task,state:cancellationRequested?'cancel_requested':'running',
      cancellationRequested,secret:'not returned'}}));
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
    redirect=true;
    expect(await bridge(task)).toBeUndefined();
    expect(requests).toEqual([
      {url:'/v1/runtime/tasks/'+task,auth:'Bearer rundo-owner-'+token,method:'GET'},
      {url:'/v1/runtime/tasks/'+task+'/cancel',auth:'Bearer rundo-owner-'+token,method:'POST'},
      {url:'/v1/runtime/tasks/'+task,auth:'Bearer rundo-owner-'+token,method:'GET'},
    ]);
  }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));}
});
