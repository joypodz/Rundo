import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { Store } from '../src/storage/sqlite-store.ts';
import { codexExecutor } from '../src/agents/codex-cli.ts';
import { codexAppExecutor } from '../src/agents/codex-app.ts';
import { qoderExecutor } from '../src/agents/qoder-acp.ts';
import { runOne } from '../src/core/worker.ts';
import { demoExecutor } from '../src/agents/mock.ts';
import { localChannel } from '../src/channels/local.ts';
import type { Executor } from '../src/core/contracts.ts';

const option=process.argv[2];
const app=process.argv[3]==='--app-server';
const qoder=process.argv[3]==='--qoder';
const transport=qoder?'qoder-acp':app?'app-server-stdio':'cli-exec';
if((process.argv.length!==3 && !(process.argv.length===4 && (app || qoder))) || !['--real','--fixture'].includes(option)) {
  console.error('Usage: npm run accept:cloud -- (--real | --fixture) [--app-server | --qoder]');
  process.exit(64);
}
const fixture=option==='--fixture';
process.umask(0o077);
const scratch=resolve('.rundo-accept');
await mkdir(scratch,{recursive:true,mode:0o700});
const dir=await mkdtemp(join(scratch,'run-'));
const store=new Store(join(dir,'tasks.sqlite'));
const verify:Record<string,boolean>={};
const mode=fixture?'protocol-fixture':qoder?'real-qoder':'real-codex';
let stage='prepare';
const base='# Rundo cloud acceptance\n';
function git(cwd:string,...args:string[]) {
  return execFileSync('git',args,{cwd,stdio:'pipe',encoding:'utf8',timeout:10000});
}
function requireCheck(name:string,ok:boolean) {
  verify[name]=ok;
  if(!ok)throw new Error('验收项未通过：'+name);
}
try {
  const repo=join(dir,'baseline'),state=join(dir,'state'),clean=join(dir,'clean');
  await mkdir(repo);await mkdir(state);
  git(repo,'init','-q');
  await writeFile(join(repo,'README.md'),base);
  git(repo,'add','README.md');
  git(repo,'-c','user.name=Rundo Acceptance','-c','user.email=acceptance@example.invalid','commit','-qm','fixture baseline');
  let exe=qoder?'qoder':'codex';
  if(fixture) {
    exe=join(dir,'fixture-codex.cjs');
    if(app || qoder) await writeFile(exe,'#!'+process.execPath+'\n'+await readFile(new URL(qoder?'../test/fixtures/qoder-acp.fixture.cjs':'../test/fixtures/app-server.fixture.cjs',import.meta.url),'utf8'),{mode:0o700});
    else await writeFile(exe,`#!${process.execPath}
const fs=require('node:fs');process.stdin.resume();
process.stdin.on('end',()=>{console.log(JSON.stringify({type:'thread.started',thread_id:'fixture-session'}));
setTimeout(()=>{fs.appendFileSync('README.md','RUNDO_TRACKED_OK\\n');fs.writeFileSync('smoke.txt','RUNDO_NEW_OK\\n');
console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'Fixture completed'}}));
console.log(JSON.stringify({type:'turn.completed'}));},400);});
`,{mode:0o700});
  }
  const submit=(eventId:string,text:string,executor:string)=>store.submit(localChannel.normalize({messageId:eventId,text}),executor).task;
  const primary=submit('delivery','Update this disposable fixture only: append exactly the line RUNDO_TRACKED_OK to README.md and create smoke.txt with exactly one line RUNDO_NEW_OK. End both files with a newline. Do not edit other files; do not commit or push.','codex');
  const registry=new Map<string,Executor>([['codex',qoder?qoderExecutor(repo,state,exe,fixture||process.env.RUNDO_QODER_ISOLATED==='1'):(app?codexAppExecutor:codexExecutor)(repo,state,exe)],['demo',demoExecutor]]);
  stage='worker';
  const done=runOne(store,registry,75000);
  let secondary;
  let observedRunning=false;
  try {
    // runOne claims synchronously, before it starts the external process.
    observedRunning=store.get(primary.id)?.state==='running';
    secondary=submit('second','Check that intake is available during execution','demo');
  } finally { await done; }
  requireCheck('acceptedSecondWhileFirstRunning',observedRunning && secondary?.state==='queued');
  const first=store.get(primary.id)!;
  if(first.state!=='succeeded') {
    console.log(JSON.stringify({mode,transport,status:'blocked-or-failed',stage,state:first.state,reason:first.error,checks:verify}));
    process.exitCode=1;
  } else {
    stage='verify-delivery';
    requireCheck('sessionRecorded',!!first.session && (fixture || first.session!=='fixture-session'));
    const {artifact}=JSON.parse(first.result!);
    git(dir,'clone','-q','--no-local',repo,clean);
    git(clean,'apply','--check',artifact);
    git(clean,'apply',artifact);
    requireCheck('trackedFileDelivered',(await readFile(join(clean,'README.md'),'utf8'))===base+'RUNDO_TRACKED_OK\n');
    requireCheck('newFileDelivered',(await readFile(join(clean,'smoke.txt'),'utf8'))==='RUNDO_NEW_OK\n');
    const changes=git(clean,'status','--porcelain').trimEnd().split('\n').map(l=>l.trim()).sort();
    requireCheck('onlyRequestedFiles',JSON.stringify(changes)===JSON.stringify(['?? smoke.txt','M README.md'].sort()));
    requireCheck('sourceUnchanged',git(repo,'status','--porcelain')==='');
    await runOne(store,registry,10000);
    requireCheck('secondTaskCompleted',store.get(secondary!.id)?.state==='succeeded');
    const count=store.db.prepare('SELECT count(*) AS n FROM outbox').get();
    requireCheck('bothCompletionNoticesStored',Number(count?.n)===2);
    console.log(JSON.stringify({mode,transport,status:fixture?'fixture-passed':qoder?'real-qoder-passed':'real-codex-passed',checks:verify}));
  }
} catch {
  // Keep cloud logs free of subprocess argv, auth details, and private paths.
  console.log(JSON.stringify({mode,transport,status:'failed',stage,checks:verify}));
  process.exitCode=1;
} finally {
  store.close();
  await rm(dir,{recursive:true,force:true});
}
