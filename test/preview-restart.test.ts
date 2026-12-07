import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { AddressInfo } from 'node:net';

test('云端验收台完整重启：同一任务和通知仍可查，重复消息不会重跑', {timeout:30000}, async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-preview-restart-'));
  const probe=createServer();
  probe.listen(0,'127.0.0.1');
  await once(probe,'listening');
  const port=(probe.address() as AddressInfo).port;
  await new Promise<void>(resolve=>probe.close(()=>resolve()));
  const origin='http://127.0.0.1:'+port;
  const children:ChildProcess[]=[];
  async function stop(child:ChildProcess){
    if(child.exitCode!==null || child.signalCode!==null)return;
    const exited=once(child,'exit');
    child.kill('SIGTERM');
    const timer=setTimeout(()=>child.kill('SIGKILL'),3000);
    try{await exited;}finally{clearTimeout(timer);}
  }
  t.after(async()=>{
    await Promise.all(children.map(stop));
    await rm(dir,{recursive:true,force:true});
  });
  async function waitFor(ready:()=>Promise<boolean>, ms:number){
    const deadline=Date.now()+ms;
    while(Date.now()<deadline){
      if(await ready().catch(()=>false))return;
      await sleep(50);
    }
    assert.fail('等待云验收台状态超时');
  }
  async function start(){
    const file=fileURLToPath(new URL('../src/web-dev.ts',import.meta.url));
    const child=spawn(process.execPath,[file,'--port',String(port)],{cwd:dir,stdio:'ignore'});
    children.push(child);
    await waitFor(async()=>(await fetch(origin+'/health',{signal:AbortSignal.timeout(400)})).ok,3500);
    return child;
  }
  const first=await start();
  const home=await fetch(origin+'/');assert.match(await home.text(),/发送跟进/);
  const cookie=home.headers.get('set-cookie')!.split(';')[0];
  const task={text:'跨重启验收',eventId:randomUUID(),scenario:'success'};
  const submit=()=>fetch(origin+'/api/tasks',{method:'POST',headers:{cookie,'Content-Type':'application/json','X-Rundo-Request':'1'},body:JSON.stringify(task)});
  const query=(url:string)=>fetch(origin+url,{headers:{cookie}}).then(x=>x.json());
  const accepted=await submit();assert.equal(accepted.status,201);
  const id=(await accepted.json()).task.id;
  const followupPath='/api/tasks/'+id+'/followups';
  const followup={text:'跨重启保留这条跟进',eventId:randomUUID()};
  const sendFollowup=()=>fetch(origin+followupPath,{method:'POST',headers:{cookie,'Content-Type':'application/json','X-Rundo-Request':'1'},body:JSON.stringify(followup)});
  assert.equal((await sendFollowup()).status,201);
  assert.equal((await sendFollowup()).status,200);
  await waitFor(async()=> (await query('/api/inbox')).messages.some((m:{id:string})=>m.id===id+':terminal'),12000);
  const before=(await query('/api/inbox')).messages;
  await stop(first);
  await start();
  const tasks=(await query('/api/tasks')).tasks;
  assert.equal(tasks.length,1);
  assert.equal(tasks[0].id,id);
  assert.equal(tasks[0].state,'succeeded');
  assert.deepEqual((await query('/api/inbox')).messages,before);
  assert.match(before[0].text,/模拟执行已读取 1 条任务跟进/);
  assert.deepEqual((await query(followupPath)).followups.map((f:{text:string,status:string})=>[f.text,f.status]),
    [[followup.text,'processed']]);
  assert.equal((await sendFollowup()).status,200);
  const replay=await submit();assert.equal(replay.status,200);
  assert.equal((await replay.json()).task.id,id);
  assert.equal((await query('/api/inbox')).messages.length,1);
});
