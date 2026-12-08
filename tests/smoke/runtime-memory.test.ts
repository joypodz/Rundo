import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {expect,it} from 'vitest';
import {makeRuntimeTaskRoutes} from '../../apps/server/src/runtime-task-routes.ts';
import {SqliteRuntimeArtifacts} from '../../packages/db/src/runtime-artifacts.ts';
import {SqliteRuntimeLedger} from '../../packages/db/src/runtime-ledger.ts';

it('freezes only scoped and hand-saved memories into a Web approval and keeps receipt idempotent',async()=>{
  const database=new DatabaseSync(':memory:'),owner={tenant:'fixture',actor:'owner'},other={...owner,actor:'other'};
  const ledger=new SqliteRuntimeLedger(database);
  const config={driverId:'local-acp',ledger,async authenticate(req:Request){
    if(req.headers.get('authorization')==='fixture-owner')return owner;
    if(req.headers.get('authorization')==='fixture-other')return other;
  }};
  const app=makeRuntimeTaskRoutes({...config,memories:{store:ledger,workspace:'scope-one'}});
  const request=(path:string,body?:object,auth='fixture-owner')=>app.request('/v1/runtime/tasks'+path,{
    method:body?'POST':'GET',headers:{authorization:auth,'content-type':'application/json'},
    body:body?JSON.stringify(body):undefined,
  });
  try{
    expect((await request('/memories',undefined,'untrusted')).status).toBe(401);
    expect((await makeRuntimeTaskRoutes(config).request('/v1/runtime/tasks/memories',
      {headers:{authorization:'fixture-owner'}})).status).toBe(404);
    ledger.addMemoryRule(other,'scope-one','other owner rule');
    ledger.addMemoryRule(owner,'scope-two','other workspace rule');
    const added=await request('/memories',{body:'saved synthetic preference'});
    expect(added.status).toBe(201);
    const {rule}=await added.json();
    const input={messageId:randomUUID(),text:'new task'};
    const accepted=await request('',input);
    expect(accepted.status).toBe(201);
    const {task}=await accepted.json();
    const preview=await (await request('/'+task.id)).json();
    const text=preview.task.promptReview.text;
    expect(text).toContain('saved synthetic preference');
    expect(text).not.toMatch(/other owner rule|other workspace rule/);
    expect(preview.task.promptReview.actionDigest).toBe(task.approval.actionDigest);
    expect((await request('/memories/'+rule.id+'/remove',{},'fixture-other')).status).toBe(404);
    expect((await request('/memories/'+rule.id+'/remove',{})).status).toBe(200);
    const replay=await request('',input);
    expect(replay.status).toBe(200);
    expect((await replay.json()).task.id).toBe(task.id);
    expect((await request('',{...input,text:'changed'})).status).toBe(409);
    const {task:next}=await (await request('',{...input,messageId:randomUUID()})).json();
    expect((await (await request('/'+next.id)).json()).task.promptReview.text).toBe('new task');
  }finally{database.close();}
});

it('explicitly remembers only owner-authored corrections from an immutable Web artifact',async()=>{
  const db=new DatabaseSync(':memory:'),owner={tenant:'fixture',actor:'owner'},other={...owner,actor:'other'};
  const ledger=new SqliteRuntimeLedger(db),artifacts=new SqliteRuntimeArtifacts(db,ledger);
  const config={driverId:'local-acp',ledger,externalSources:{slack:'registered'},artifacts:{store:artifacts,async read(){throw Error('unused');}},
    async authenticate(req:Request){
      if(req.headers.get('authorization')==='fixture-owner')return owner;
      if(req.headers.get('authorization')==='fixture-other')return other;
    }};
  const base='/v1/runtime/tasks',app=makeRuntimeTaskRoutes({...config,memories:{store:ledger,workspace:'scope-one'}});
  const request=(path:string,body?:object,authorization='fixture-owner')=>app.request(base+path,{
    method:body?'POST':'GET',headers:{authorization,'content-type':'application/json'},body:body?JSON.stringify(body):undefined,
  });
  const text='--- a/app.ts\n+++ b/app.ts\n@@ -1 +1 @@\n-from artifact\n+not a rule\n';
  try{
    const input={messageId:randomUUID(),text:'original task'},source={channel:'web',installation:'runtime',thread:'direct',...input} as const;
    const {task}=ledger.receive(owner,source,'local-acp');
    const {task:im}=ledger.receive(owner,{...source,channel:'slack',installation:'registered',thread:'synthetic',messageId:randomUUID()},'local-acp');
    const patch=artifacts.save(owner,task.id,{name:'change.diff',text})!;
    const imPatch=artifacts.save(owner,im.id,{name:'change.diff',text})!;
    const note={id:randomUUID(),start:0,end:12,comment:'Keep imports sorted independently.',sha256:patch.sha256};
    const artifact='/'+task.id+'/artifacts/'+patch.id,route=artifact+'/notes/'+note.id+'/remember';
    const proof={sha256:patch.sha256};
    expect((await request(artifact+'/notes',note)).status).toBe(201);
    expect(ledger.listMemoryRules(owner,'scope-one')).toEqual([]);
    expect((await request(route,proof,'invalid')).status).toBe(401);
    expect((await request(route,proof,'fixture-other')).status).toBe(404);
    expect((await request(route,{...proof,body:'injected replacement'})).status).toBe(400);
    expect((await request(route,{sha256:'0'.repeat(64)})).status).toBe(409);
    expect((await request(route,proof)).status).toBe(201);
    expect((await request(route,proof)).status).toBe(409);
    const correction={...proof,body:'Do not rewrite the original comment.'};
    expect((await request('/'+im.id+'/artifacts/'+imPatch.id+'/diff/remember',correction)).status).toBe(404);
    expect((await request(artifact+'/diff/remember',{...correction,body:'中'.repeat(180)})).status).toBe(400);
    expect((await request(artifact+'/diff/remember',correction)).status).toBe(201);
    expect(await (await request('/'+task.id+'/accepted-diffs')).json()).toEqual({items:[]});
    expect(ledger.get(owner,task.id)?.text).toBe(input.text);
    expect(ledger.listMemoryRules(owner,'scope-two')).toEqual([]);
    expect(ledger.listMemoryRules(other,'scope-one')).toEqual([]);
    const {task:next}=await (await request('',{...input,messageId:randomUUID()})).json();
    const review=(await (await request('/'+next.id)).json()).task.promptReview.text;
    expect(review).toContain(note.comment);
    expect(review).toContain(correction.body);
    expect(review).not.toMatch(/--- a|from artifact|not a rule/);
  }finally{db.close();}
});
