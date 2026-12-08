import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {Ledger,MockDevices} from '../packages/db/src/index.ts';
import {ControlPlane} from '../tests/helpers/server/legacy-preview/control-plane.ts';
import {makeApp} from '../tests/helpers/server/legacy-preview/app.ts';
import {MockDriver} from '../tests/helpers/agent-drivers/in-memory-driver.ts';

const who={tenant:'one',actor:'owner'};
const inbound={channel:'cli',installation:'test',thread:'test',messageId:'run',text:'sample task'};

test('Mock text artifacts are capped, private, and idempotent after restart',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-artifact-')),path=join(dir,'ledger.sqlite');
  let db=new Ledger(path);
  const devices=new MockDevices(':memory:');
  t.after(async()=>{devices.close();db.close();await rm(dir,{recursive:true,force:true});});
  const auth=(req:Request)=>{
    const actor=req.headers.get('authorization');
    return actor?{...who,actor}:undefined;
  };
  let plane=new ControlPlane(db,new MockDriver(),'mock'),app=makeApp(plane,auth,devices);
  const id=plane.receive(who,inbound).task.id;
  const url='/v1/tasks/'+id+'/artifacts';
  const input={requestId:randomUUID(),name:'notes.diff',text:'<script>treated as text</script>'};
  const post=(data:unknown,authorization='owner')=>app.request(url,{method:'POST',body:JSON.stringify(data),
    headers:{authorization,'content-type':'application/json'}});
  assert.equal((await post(input,'')).status,401);
  assert.equal((await post(input,'other')).status,404);
  assert.equal((await post({...input,name:'../report.txt'})).status,400);
  assert.equal((await post({...input,text:'中'.repeat(6000)})).status,400);
  const saved=await post(input);
  assert.equal(saved.status,201);
  const {ref}=await saved.json() as {ref:string};
  assert.match(ref,/^artifact:\/\/[a-f0-9-]{36}$/);
  const download='/v1/artifacts/'+ref.split('//')[1];
  const attached=await app.request(download,{headers:{authorization:'owner'}});
  assert.equal(attached.headers.get('Content-Disposition'),'attachment; filename="notes.diff"');
  assert.equal(attached.headers.get('X-Content-Type-Options'),'nosniff');
  assert.match(attached.headers.get('Content-Type')!,/^text\/plain/);
  assert.equal(await attached.text(),input.text);
  assert.equal((await app.request(download,{headers:{authorization:'other'}})).status,404);
  const list=await app.request(url,{headers:{authorization:'owner'}});
  assert.deepEqual(await list.json(),{artifacts:[{ref,name:input.name,bytes:Buffer.byteLength(input.text)}]});
  db.close();db=new Ledger(path);
  plane=new ControlPlane(db,new MockDriver(),'mock');app=makeApp(plane,auth,devices);
  assert.deepEqual(await (await post(input)).json(),{ref,duplicate:true});
  assert.equal((await post({...input,text:'different'})).status,409);
  for(let i=0;i<7;i++)assert.equal((await post({...input,requestId:randomUUID()})).status,201);
  assert.equal((await post({...input,requestId:randomUUID()})).status,409);
});

test('schema version one upgrades without replacing existing task records',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-up-artifact-')),path=join(dir,'ledger.sqlite');
  t.after(()=>rm(dir,{recursive:true,force:true}));
  let db=new Ledger(path);
  const {task}=db.receive(who,{...inbound,channel:'cli'},'mock');
  db.close();
  const raw=new DatabaseSync(path);
  raw.exec('DROP TABLE mock_artifacts; PRAGMA user_version=1;');
  raw.close();
  db=new Ledger(path);
  assert.equal(db.get(who,task.id)?.text,inbound.text);
  assert.ok(db.writeMockArtifact(who,task.id,{requestId:randomUUID(),name:'sample.txt',text:'artifact'}));
  db.close();
});
