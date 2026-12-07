import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, mkdir, readFile, chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { Store } from '../src/storage/sqlite-store.ts';
import { runOne } from '../src/core/worker.ts';
import { localChannel,localRoute } from '../src/channels/local.ts';
import { codexExecutor } from '../src/agents/codex-cli.ts';
import { routeKey, type Executor } from '../src/core/contracts.ts';

const event = (id:string) => localChannel.normalize({messageId:id,text:'添加一个说明文件'});
async function fixture(t:TestContext) {
  const dir = await mkdtemp(join(tmpdir(),'rundo-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const file=join(dir,'db.sqlite');
  const store=new Store(file);
  t.after(()=>store.close());
  return {dir,file,store};
}
const caps = {cancellation:true,interactiveApproval:false,resume:false};
test('消息重发只接单一次，重开数据库仍保留任务',async t=>{
  const {file,store}=await fixture(t);
  const x=store.submit(event('replay'),'demo');
  const re=new Store(file);
  try { assert.deepEqual(re.submit(event('replay'),'demo'),{task:x.task,duplicate:true}); }
  finally { re.close(); }
});
test('执行中依然能接第二个任务，结果以原路由记入 outbox',async t=>{
  const {file,store}=await fixture(t);
  const x=store.submit(event('first'),'demo');
  let release!:()=>void;
  const barrier=new Promise<void>(r=>release=r);
  const executor:Executor={capabilities:caps,async run(_task,{onSession}) {
    onSession('session-1'); await barrier; return {summary:'OK',verification:'模拟'};
  }};
  const running=runOne(store,new Map([['demo',executor]]));
  const gateway=new Store(file);
  try {
    assert.equal(gateway.get(x.task.id)?.state,'running');
    const y=gateway.submit(event('second'),'demo');
    assert.equal(y.task.state,'queued');
    assert.equal(gateway.get(x.task.id)?.session,'session-1');
  } finally { gateway.close(); release(); }
  await running;
  assert.equal(store.get(x.task.id)?.state,'succeeded');
  assert.equal(store.db.prepare('SELECT route FROM outbox').get()?.route,routeKey(localRoute));
});
test('租约丢失转待核对，不重复启动，旧 Worker 不能覆盖',async t=>{
  const {store}=await fixture(t);
  const x=store.submit(event('lease'),'demo');
  const attempt=store.claim(10,0)!;
  assert.equal(store.recover(11),1);
  assert.equal(store.claim(100),undefined);
  store.finish(x.task.id,attempt.token!,'succeeded',{summary:'stale',verification:'none'},null);
  assert.equal(store.get(x.task.id)?.state,'needs_review');
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM outbox').get()?.n,1);
});
test('不同路由不能取消；排队任务与运行任务均可取消',async t=>{
  const {store}=await fixture(t);
  const q=store.submit(event('queued'),'demo');
  assert.equal(store.cancel(q.task.id,'other'),undefined);
  assert.equal(store.cancel(q.task.id,q.task.route)?.state,'cancelled');
  const x=store.submit(event('running'),'demo');
  const executor:Executor={capabilities:caps,async run(_task,{signal}) {
    await sleep(10000,undefined,{signal}); return {summary:'not returned',verification:'none'};
  }};
  const done=runOne(store,new Map([['demo',executor]]));
  store.cancel(x.task.id,x.task.route);
  await done;
  assert.equal(store.get(x.task.id)?.state,'cancelled');
});
test('Codex 协议替身：干净副本可应用已有文件修改和新文件补丁',async t=>{
  const {dir,store}=await fixture(t);
  const repo=join(dir,'repo'), state=join(dir,'state'), executable=join(dir,'fake-codex');
  await mkdir(repo); await mkdir(state);
  const git=(...args:string[])=>execFileSync('git',args,{cwd:repo,stdio:'pipe'});
  git('init'); await writeFile(join(repo,'README.md'),'baseline\n'); git('add','.'); git('-c','user.name=Rundo','-c','user.email=rundo@example.test','commit','-m','baseline');
  await writeFile(executable,`#!${process.execPath}
let input='';
process.stdin.setEncoding('utf8');
process.stdin.on('data',s=>input+=s);
process.stdin.on('end',()=>{
 if (!input.includes('添加一个说明文件') || !process.argv.includes('workspace-write')) process.exit(9);
 require('node:fs').appendFileSync('README.md','tracked update\\n');
 require('node:fs').writeFileSync('new.txt','result\\n');
 console.log(JSON.stringify({type:'thread.started',thread_id:'fixture-thread'}));
 console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'Created new.txt'}}));
 console.log(JSON.stringify({type:'turn.completed'}));
});
`); await chmod(executable,0o700);
  const task=store.submit(event('fixture'),'codex').task;
  await runOne(store,new Map([['codex',codexExecutor(repo,state,executable)]]));
  const final=store.get(task.id)!;
  assert.equal(final.state,'succeeded',final.error ?? '');
  assert.equal(final.session,'fixture-thread');
  const artifact = JSON.parse(final.result!).artifact;
  const patch = await readFile(artifact,'utf8');
  assert.match(patch,/\+result/);
  assert.match(patch,/\+tracked update/);
  const clean=join(dir,'clean');
  git('clone','--no-local',repo,clean);
  execFileSync('git',['apply','--check',artifact],{cwd:clean});
  execFileSync('git',['apply',artifact],{cwd:clean});
  assert.equal(await readFile(join(clean,'README.md'),'utf8'),'baseline\ntracked update\n');
  assert.equal(await readFile(join(clean,'new.txt'),'utf8'),'result\n');
  assert.equal(await readFile(join(repo,'README.md'),'utf8'),'baseline\n');
  assert.equal(git('status','--porcelain').toString(),'');
  await writeFile(executable,`#!/bin/sh
printf '%s\\n' 'private-token=example-secret Read-only file system' >&2
exit 1
`);
  const failure=store.submit(event('failure'),'codex').task;
  await runOne(store,new Map([['codex',codexExecutor(repo,state,executable)]]));
  const failed=store.get(failure.id)!;
  assert.equal(failed.state,'failed');
  assert.match(failed.error!,/只读/);
  assert.doesNotMatch(failed.error!,/example-secret/);
});
