import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { qoderExecutor } from '../src/agents/qoder-acp.ts';
import { localChannel } from '../src/channels/local.ts';
import { Store } from '../src/storage/sqlite-store.ts';
import { runOne } from '../src/core/worker.ts';

test('Qoder ACP：隔离门槛、默认不批准、中断协议',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'rundo-qoder-'));
 const state=join(dir,'state'),repo=join(dir,'repo'), exe=join(dir,'qoder.cjs');
 const store=new Store(join(dir,'db'));
 t.after(async()=>{store.close();await rm(dir,{recursive:true,force:true});});
 await mkdir(state);await mkdir(repo);
 execFileSync('git',['init','-q'],{cwd:repo});
 await writeFile(join(repo,'README.md'),'test\n');
 execFileSync('git',['add','README.md'],{cwd:repo});
 execFileSync('git',['-c','user.name=Fixture','-c','user.email=test@example.invalid','commit','-qm','baseline'],{cwd:repo});
 await writeFile(exe,'#!'+process.execPath+'\n'+await readFile(new URL('./fixtures/qoder-acp.fixture.cjs',import.meta.url),'utf8'),{mode:0o700});
 const submit=(text:string)=>store.submit(localChannel.normalize({messageId:text,text}),'qoder').task;
 const safeRegistry=new Map([['qoder',qoderExecutor(repo,state,exe,false)]]);
 const blocked=submit('NO_ISOLATION');
 await runOne(store,safeRegistry,5000);assert.match(store.get(blocked.id)?.error||'',/操作系统隔离/);
 const registry=new Map([['qoder',qoderExecutor(repo,state,exe,true)]]);
 const first=submit('WAIT_FOR_INTERRUPT');
 const doing=runOne(store,registry,5000);
 try{
   for(let i=0;i<80&&!store.get(first.id)?.session;i++)await sleep(20);
   assert.equal(store.get(first.id)?.session,'fixture-session');
 }finally{store.cancel(first.id,first.route);await doing;}
 assert.equal(store.get(first.id)?.state,'cancelled');
 assert.equal(await readFile(join(state,'work',first.id,'checkout','interrupt-observed'),'utf8'),'yes');
 const second=submit('REQUEST_APPROVAL');
 await runOne(store,registry,5000);
 const rejected=store.get(second.id)!;
 assert.equal(rejected.state,'failed');assert.match(rejected.error!,/未获批准/);assert.equal(rejected.result,null);
 assert.equal(await readFile(join(state,'work',second.id,'checkout','approval-denied'),'utf8'),'yes');
});
