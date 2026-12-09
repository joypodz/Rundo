import assert from 'node:assert/strict';
import {createHmac,randomBytes,randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {PreviewCapabilities} from '../../helpers/protocol/preview-capabilities.ts';
import {MockDriver} from '../../helpers/agent-drivers/in-memory-driver.ts';
import {Ledger} from '../../helpers/server/data/index.ts';
import {ControlPlane} from '../../helpers/server/legacy-preview/control-plane.ts';
import {makeApp} from '../../helpers/server/legacy-preview/app.ts';
import {makeProtocolFixture} from '../../helpers/server/legacy-preview/protocol-fixture.ts';
import {listenFixtureWeb} from '../../helpers/contract/loopback-web.ts';

const owner={tenant:'github-proof',actor:'owner'},outsider={...owner,actor:'other'};
const user={id:72001,login:'rundo-fixture-operator',type:'User'};
const create=(comment=75001,issue=41)=>({
  action:'created',installation:{id:73001},repository:{id:71001,full_name:'rundo-fixture/example-repo',private:true},
  sender:user,issue:{id:74000+issue,number:issue,state:'open'},comment:{id:comment,user,body:'/rundo 合成私有任务'},
});

test('signed GitHub Mock admission requires approval and persists scoped comment and delivery dedupe',async t=>{
  const temp=await mkdtemp(join(tmpdir(),'rundo-github-fixture-')),file=join(temp,'ledger.sqlite');
  const secret=randomBytes(32).toString('hex'),childKey=createHmac('sha256',Buffer.from(secret,'hex'))
    .update('rundo/fixture/github/v1').digest('hex');
  const driver=new MockDriver();
  let ledger=new Ledger(file),plane=new ControlPlane(ledger,driver,'preview-mock');
  const make=(enable=true)=>{
    const fixture=makeProtocolFixture((scope,actor,input)=>plane.receiveExternal(scope,actor,input,()=>true),secret,undefined,
      enable?(_scope,actor,input,delivery)=>plane.receiveMockGitHub(actor,input,delivery):undefined,
      enable?(_scope,actor,input,delivery,id)=>plane.stopMockGitHub(actor,input,delivery,id):undefined);
    return makeApp(plane,req=>req.headers.get('authorization')==='Fixture'?owner:
      req.headers.get('authorization')==='Other'?outsider:undefined,undefined,undefined,undefined,false,fixture);
  };
  let http=await listenFixtureWeb(make(),true);
  t.after(async()=>{await http.close();ledger.close();await rm(temp,{recursive:true,force:true});});
  const endpoint='/v1/mock/channels/github';
  assert.equal(PreviewCapabilities.parse(await (await http.request('/v1/mock/capabilities')).json()).local.githubFixture,true);
  const sign=(raw:string|Buffer)=>'sha256='+createHmac('sha256',childKey).update(raw).digest('hex');
  const send=(body:object|string|Buffer,opts:{delivery?:string;event?:string;authorization?:string;signature?:string}={})=>{
    const raw=typeof body==='string'||Buffer.isBuffer(body)?body:JSON.stringify(body);
    return fetch(http.origin+endpoint,{method:'POST',body:typeof raw==='string'?raw:new Uint8Array(raw),redirect:'error',
      signal:AbortSignal.timeout(3000),headers:{authorization:opts.authorization??'Fixture','content-type':'application/json',
        'x-github-event':opts.event??'issue_comment','x-github-delivery':opts.delivery??randomUUID(),
        'x-hub-signature-256':opts.signature??sign(raw)}});
  };
  const input=create(),receipt=randomUUID();
  assert.equal((await send(input,{authorization:'Invalid'})).status,401);
  assert.equal((await send(input,{delivery:'not-a-delivery'})).status,400);
  assert.equal((await send(input,{event:'pull_request'})).status,204);
  assert.equal((await send(input,{signature:sign(JSON.stringify(input)+' ')})).status,401);
  assert.equal((await send(Buffer.from([0xf0,0x28,0x8c,0x28]))).status,400);
  assert.equal((await send(' '.repeat(65_537))).status,413);
  for(const unauthorized of [
    {...input,repository:{...input.repository,full_name:'other/repo'}},
    {...input,installation:{id:1}},
    {...input,sender:{...user,id:5}},
    {...input,comment:{...input.comment,user:{...user,type:'Bot'}}},
    {...input,issue:{...input.issue,number:43}},
    {...input,issue:{...input.issue,pull_request:{}}},
    {...input,action:'edited'},
    {...input,comment:{...input.comment,body:'an ordinary issue comment'}},
    {...input,comment:{...input.comment,body:'/rundo /stop not-accepted'}},
  ])assert.equal((await send(unauthorized)).status,204);
  const admitted=await send(input,{delivery:receipt});
  assert.equal(admitted.status,201);
  const {id}=await admitted.json() as {id:string};
  assert.equal((await plane.tick(owner,id))?.state,'queued');
  assert.equal(ledger.get(owner,id)?.approval?.state,'pending');
  assert.deepEqual(await (await send(input,{delivery:receipt})).json(),{id,duplicate:true});
  const alternate=randomUUID(); // Authentic bytes with a delivery header rewritten cannot start more work.
  assert.deepEqual(await (await send(input,{delivery:alternate})).json(),{id,duplicate:true});
  assert.equal((await send(create(75002),{delivery:alternate})).status,409);
  assert.equal((await send(create(75001,42))).status,409);
  assert.equal((await send(input,{authorization:'Other'})).status,409);
  assert.equal((await send({...input,comment:{...input.comment,body:'/rundo changed content'}})).status,409);
  assert.equal((await send(input,{delivery:receipt,event:'push'})).status,204);
  const unsupported=make(false);
  assert.equal((await unsupported.request(endpoint+'/preview?thread=github-71001:41',{headers:{authorization:'Fixture'}})).status,404);
  assert.equal((await http.request(endpoint+'/fragments',{},'Fixture')).status,404);

  const source='github-71001:41',preview=endpoint+'/preview?thread=';
  const raw=await (await http.request(preview+source)).text();
  assert.doesNotMatch(raw,/合成私有任务|rundo-fixture-operator|comment-75001|rundo-fixture\/example-repo/);
  const pending=(JSON.parse(raw) as {pending:Array<{taskId:string}>}).pending;
  assert.deepEqual(pending.map(item=>item.taskId),[id]);
  assert.deepEqual((await (await http.request(preview+'github-71001:42')).json() as {pending:unknown[]}).pending,[]);
  assert.deepEqual((await (await http.request(preview+source,undefined,'Other')).json() as {pending:unknown[]}).pending,[]);
  const asCard=await http.request(endpoint+'/approvals?format=card&thread='+source);
  assert.equal(asCard.status,200);
  const {cards}=await asCard.json() as {cards:[{actions:[{payload:Record<string,unknown>}]}]};
  const decision=cards[0].actions[0].payload;
  assert.equal((await http.request(endpoint+'/approvals/decide',{...decision,thread:'github-71001:42'})).status,404);
  assert.equal((await http.request(endpoint+'/approvals/decide',decision)).status,200);
  const running=await plane.tick(owner,id);
  assert.equal(running?.state,'running');
  const queuedReply=await send(create(75004));
  const {id:queuedId}=await queuedReply.json() as {id:string};
  const stop=(n:number,target:string,issue=41)=>{
    const input=create(n,issue);return {...input,comment:{...input.comment,body:'/rundo-stop '+target}};
  };
  const stopComment=stop(75010,id),stopDelivery=randomUUID(),stopAlias=randomUUID();
  assert.equal((await send(stopComment,{signature:'wrong'})).status,401);
  assert.equal((await send(stop(75010,'missing'))).status,400);
  assert.equal((await send(stopComment,{authorization:'Other'})).status,404);
  assert.equal((await send(stop(75010,id,42),{delivery:stopDelivery})).status,404);
  assert.equal((await send(stop(75001,id),{delivery:receipt})).status,409);
  assert.deepEqual(await (await send(stopComment,{delivery:stopDelivery})).json(),
    {action:'stop',taskId:id,state:'cancel_requested',duplicate:false});
  assert.deepEqual(await (await send(stopComment,{delivery:stopAlias})).json(),
    {action:'stop',taskId:id,state:'cancel_requested',duplicate:true});
  assert.equal((await send(stop(75010,queuedId))).status,409);
  assert.equal((await send(create(75010))).status,409);
  assert.equal((await send(create(75011),{delivery:stopAlias})).status,409);
  assert.equal(ledger.get(owner,id)?.state,'cancel_requested');
  let inspected=await http.request(preview+source);
  assert.deepEqual((await inspected.json() as {ready:unknown[]}).ready,[]);
  driver.finish(running!.externalId!,'cancelled');
  assert.equal((await plane.tick(owner,id))?.state,'cancelled');
  const done=await http.request(preview+source);
  assert.deepEqual((await done.json() as {ready:unknown[]}).ready,[{taskId:id,state:'cancelled'}]);
  assert.deepEqual(await (await send(stop(75012,queuedId))).json(),
    {action:'stop',taskId:queuedId,state:'cancelled',duplicate:false});
  assert.equal(ledger.get(owner,queuedId)?.approval?.state,'withdrawn');

  await http.close();ledger.close();
  ledger=new Ledger(file);plane=new ControlPlane(ledger,driver,'preview-mock');
  http=await listenFixtureWeb(make(),true);
  assert.deepEqual(await (await send(input,{delivery:receipt})).json(),{id,duplicate:true});
  assert.equal((await send(create(75002),{delivery:alternate})).status,409);
  assert.deepEqual(await (await send(stopComment,{delivery:stopDelivery})).json(),
    {action:'stop',taskId:id,state:'cancelled',duplicate:true});
  assert.equal(ledger.get(owner,id)?.state,'cancelled');
});
