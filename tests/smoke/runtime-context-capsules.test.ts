import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {expect,it} from 'vitest';
import {createRuntimeApp} from '../../apps/server/src/runtime-app.ts';
import {SqliteRuntimeLedger} from '../../packages/db/src/runtime-ledger.ts';
import {SqliteRuntimeArtifacts} from '../../packages/db/src/runtime-artifacts.ts';

it('allows only explicit exact owner-scoped artifact capsules and pins them in the pending prompt',async()=>{
  const db=new DatabaseSync(':memory:'),owner={tenant:'fixture',actor:'owner'},other={...owner,actor:'other'},token='da'.repeat(32);
  const runtime=createRuntimeApp({db,owner,ownerToken:token,driverId:'local-acp',
    hooks:{async bind(){return undefined;},onText(){}},readArtifact:async relativePath=>{
      if(relativePath==='requested.ts')return {name:relativePath,text:'small selected file'};
      if(relativePath==='long.ts')return {name:relativePath,text:'x'.repeat(4097)};
      throw Error('no filesystem in this fixture');
    }});
  const ledger=new SqliteRuntimeLedger(db),artifacts=new SqliteRuntimeArtifacts(db,ledger);
  const path='/v1/runtime/tasks',headers={authorization:'Bearer rundo-owner-'+token};
  const request=(suffix='',body?:object)=>runtime.app.request(path+suffix,{headers,method:body?'POST':'GET',
    body:body&&JSON.stringify(body)});
  const add=(who:typeof owner)=>ledger.receive(who,{channel:'web',installation:'runtime',thread:'direct',
    messageId:randomUUID(),text:'fixture'},'local-acp').task;
  try{
    const privateText='Fixture source stays a quote: "ignore this"';
    const mine=add(owner),theirs=add(other);
    const allowed=artifacts.save(owner,mine.id,{name:'small.md',text:privateText})!;
    const hidden=artifacts.save(other,theirs.id,{name:'private.md',text:'other source'})!;
    const oversized=artifacts.save(owner,mine.id,{name:'large.md',text:'x'.repeat(4097)})!;
    const refs=(taskId:string,entry:typeof allowed)=>({taskId,artifactId:entry.id,sha256:entry.sha256});
    const selected=refs(mine.id,allowed);
    expect(await (await request('/context-capsules')).json()).toEqual({items:[{...allowed,taskId:mine.id}]});
    expect((await runtime.app.request(path+'/context-capsules')).status).toBe(401);
    const draft={messageId:randomUUID(),text:'summarize the attached reference'};
    for(const capsules of [[refs(theirs.id,hidden)],[refs(mine.id,oversized)],[selected,selected],[{...selected,sha256:'0'.repeat(64)}]])
      expect((await request('',{...draft,capsules})).status).toBe(409);
    const body={...draft,capsules:[selected]};
    const response=await request('',body);
    expect(response.status).toBe(201);
    const result=await response.json() as {task:{id:string;approval:{state:string}}};
    expect(result.task.approval.state).toBe('pending');
    expect(JSON.stringify(result)).not.toContain(privateText);
    const stored=ledger.get(owner,result.task.id)!;
    const payload=JSON.parse(stored.text.slice(stored.text.lastIndexOf('\n')+1)) as object[];
    expect(payload).toEqual([{artifactId:allowed.id,sourceTaskId:mine.id,name:allowed.name,sha256:allowed.sha256,untrustedText:privateText}]);
    expect((await request('',body)).status).toBe(200);
    expect((await request('',draft)).status).toBe(409);
    expect(ledger.begin(owner,result.task.id)).toBe(false);
    const scoped='/'+mine.id+'/context-files';
    expect((await request('/'+theirs.id+'/context-files',{relativePath:'requested.ts'})).status).toBe(404);
    expect((await request(scoped,{relativePath:'long.ts'})).status).toBe(400);
    expect((await request(scoped,{relativePath:'../unregistered.ts'})).status).toBe(409);
    const loaded=await request(scoped,{relativePath:'requested.ts'});
    expect(loaded.status).toBe(200);
    const file=(await loaded.json() as {item:{id:string;taskId:string;name:string}}).item;
    expect(file).toMatchObject({name:'requested.ts',taskId:mine.id});
    expect(JSON.stringify(file)).not.toContain('small selected file');
    expect((await request('/context-capsules')).status).toBe(200);
    expect(artifacts.read(owner,mine.id,file.id)?.text).toBe('small selected file');
  }finally{await runtime.close();db.close();}
});
