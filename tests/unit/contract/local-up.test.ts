import assert from 'node:assert/strict';
import {execFile,spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,readFile,rm,stat} from 'node:fs/promises';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import test from 'node:test';

const entry=fileURLToPath(new URL('../../../tests/helpers/rundo-preview-cli.ts',import.meta.url));
const exec=promisify(execFile);
test('up --local initializes credentials, starts foreground loopback and shuts down on SIGTERM',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-up-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const reserved=createServer().listen(0,'127.0.0.1');
  await once(reserved,'listening');
  const port=(reserved.address() as {port:number}).port;
  await new Promise<void>(resolve=>reserved.close(()=>resolve()));
  const env:NodeJS.ProcessEnv={...process.env,PORT:String(port),RUNDO_DATA_DIR:join(dir,'state'),RUNDO_STORAGE_BACKEND:'sqlite'};
  delete env.RUNDO_PREVIEW_TOKEN;
  delete env.RUNDO_MOCK_CHANNEL_SECRET;
  delete env.RUNDO_MOCK_DEVICE_WS;
  delete env.RUNDO_MOCK_DEVICE_TLS_PORT;
  delete env.RUNDO_MOCK_DEVICE_TLS_CERT_FILE;
  delete env.RUNDO_MOCK_DEVICE_TLS_KEY_FILE;
  delete env.RUNDO_MOCK_REQUIRE_PAIRING;
  delete env.RUNDO_MOCK_SCHEDULES;
  delete env.RUNDO_MOCK_HOSTED;
  delete env.RUNDO_MOCK_AGENT_SECRET;
  await assert.rejects(exec(process.execPath,[entry,'up','--remote'],{env,timeout:5_000}),/up --local/);
  await assert.rejects(stat(env.RUNDO_DATA_DIR!));
  const proc=spawn(process.execPath,[entry,'up','--local'],{env,stdio:['ignore','pipe','pipe']});
  const exited=once(proc,'exit');
  t.after(async()=>{if(proc.exitCode===null&&proc.signalCode===null){proc.kill('SIGKILL');await exited;}});
  await new Promise<void>((resolve,reject)=>{
    const timer=setTimeout(()=>reject(new Error('local server readiness timed out')),6_000);
    proc.on('exit',code=>{clearTimeout(timer);reject(new Error('local server exited '+code));});
    proc.stdout.on('data',buf=>{if(String(buf).includes('API ready')){clearTimeout(timer);resolve();}});
  });
  const request=async(...args:string[])=>JSON.parse((await exec(process.execPath,[entry,...args],{env,timeout:5000})).stdout);
  assert.deepEqual(await request('doctor'),{ok:true,mode:'mock'});
  assert.ok((await request('submit','preview task')).task.id);
  assert.equal((await stat(join(env.RUNDO_DATA_DIR!,'local.token'))).mode&0o777,0o600);
  const authorization='Bearer '+(await readFile(join(env.RUNDO_DATA_DIR!,'local.token'),'utf8')).trim();
  const capabilities=await fetch('http://127.0.0.1:'+port+'/v1/mock/capabilities',{headers:{authorization}});
  assert.equal(capabilities.status,200);
  const enabled=(await capabilities.json() as {local:{deviceWebSocket:boolean;schedules:boolean}}).local;
  assert.equal(enabled.deviceWebSocket,false);
  assert.equal(enabled.schedules,false);
  const doctor=await request('doctor','--capabilities') as {storage:string;realProviders:boolean;local:{schedules:boolean}};
  assert.equal(doctor.storage,'sqlite');
  assert.equal(doctor.realProviders,false);
  assert.equal(doctor.local.schedules,false);
  proc.kill('SIGTERM');
  assert.deepEqual(await exited,[0,null]);
  await assert.rejects(fetch('http://127.0.0.1:'+port+'/health',{signal:AbortSignal.timeout(1000)}));
});


test('selecting an unsupported storage backend fails before creating local state',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-storage-choice-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const state=join(dir,'should-not-exist');
  const env:NodeJS.ProcessEnv={...process.env,RUNDO_DATA_DIR:state,RUNDO_STORAGE_BACKEND:'postgres',
    RUNDO_POSTGRES_URL:'postgresql://never-print-this@example.invalid/sample'};
  delete env.RUNDO_PREVIEW_TOKEN;
  await assert.rejects(exec(process.execPath,[entry,'up','--local'],{env,timeout:5000}),error=>{
    const stderr=String((error as {stderr?:unknown}).stderr);
    assert.match(stderr,/不会改用 SQLite/);
    assert.doesNotMatch(stderr,/never-print-this/);
    return true;
  });
  await assert.rejects(stat(state));
  await assert.rejects(exec(process.execPath,[entry,'up','--local'],{
    env:{...env,RUNDO_STORAGE_BACKEND:'unexpected'},timeout:5000,
  }),/必须是 sqlite 或 postgres/);
  await assert.rejects(stat(state));
});
