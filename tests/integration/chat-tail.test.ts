import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {writeFile,readFile} from 'node:fs/promises';
import {expect,it,vi} from 'vitest';
import {directoryLab,origin,routes} from '../helpers/runtime-proof/directory.ts';

async function held(){
  const lab=await directoryLab();
  const peer=fileURLToPath(new URL('../helpers/runtime-proof/hold-peer.mjs',import.meta.url));
  const config={...lab.config,additionalAgents:undefined,agent:{...lab.config.agent,args:[peer,lab.dir]}};
  const session=await lab.start(config);
  session.runtime.bindLoopback(origin);
  const send=async(n:number)=>{
    const {task}=await (await session.call('',{messageId:randomUUID(),text:'Burst-'+n})).json();
    expect((await session.approve(task.id)).ok).toBe(true);
    await session.runtime.pump();
    expect((await session.get('/'+task.id)).task.state).toBe('running');
    return task.id as string;
  };
  const release=(n:number)=>writeFile(join(lab.dir,'release-'+n),'ok');
  return {lab,session,config,send,release,async close(){await session.close();await lab.close();}};
}

const watch=(...cursors:string[])=>'/chat-tail?'+cursors.map(key=>'watch='+key).join('&');

it('wakes a batch on either sealed output and keeps cursor and final checks per run',async()=>{
  const kit=await held(),{session:s,send,release}=kit;
  try{
    expect(await s.get('')).toMatchObject({chatTail:1});
    const a=await send(0),b=await send(1);
    const read=s.get(watch(a+'.0',b+'.0'));
    await release(1);
    const page=await read;
    expect(page.items).toMatchObject([
      {id:a,state:'running',after:0,nextAfter:0,chunks:[]},
      {id:b,after:0,nextAfter:1,chunks:[{seq:1,text:'回复 1'}]},
    ]);
    expect(JSON.stringify(page)).not.toMatch(/Burst|messageId|externalId|approval|actor|tenant/);
    await release(0);
    await vi.waitFor(async()=>{
      await s.runtime.pump();
      expect((await s.get('/'+a)).task.state).toBe('succeeded');
      expect((await s.get('/'+b)).task.state).toBe('succeeded');
    },{timeout:3000});
    expect((await s.get(watch(b+'.1',a+'.0'))).items).toEqual([
      {id:b,after:1,nextAfter:1,state:'succeeded',chunks:[]},
      {id:a,after:0,nextAfter:1,state:'succeeded',chunks:[{seq:1,text:'回复 0'}]},
    ]);
  }finally{await kit.close();}
});

it('refuses invalid batches, pending approvals, foreign threads, workspaces, owners and origins',async()=>{
  const kit=await held(),{lab,session:s,send,release}=kit;
  try{
    const id=await send(2),cursor=id+'.0',path=watch(cursor);
    for(const bad of [watch(),watch('not-a-task.0'),watch(id+'.128'),watch(id+'.01'),watch(id+'.0.foo'),
      watch(id+'.-1'),watch(cursor,cursor),watch(...Array.from({length:9},()=>randomUUID()+'.0'))])
      expect((await s.call(bad)).status).toBe(400);
    expect((await s.call(path,undefined,{origin:'https://example.invalid'})).status).toBe(403);
    expect((await s.call(path,undefined,{authorization:''})).status).toBe(401);
    const pending=await (await s.call('',{messageId:randomUUID(),text:'private pending'})).json();
    await release(2);
    await vi.waitFor(async()=>expect((await s.get('/'+id+'/output')).chunks).toHaveLength(1),{timeout:3000});
    for(const other of [randomUUID(),pending.task.id]){
      const r=await s.call(watch(cursor,other+'.0'));
      expect(r.status).toBe(404);expect(await r.text()).not.toMatch(/回复|private/);
    }
    for(const [table,field] of [['runtime_tasks','thread'],['runtime_session_nodes','workspace'],
      ['runtime_tasks','actor'],['runtime_tasks','installation'],['runtime_tasks','tenant']]){
      lab.db.exec('SAVEPOINT foreign_scope');
      try{
        lab.db.prepare('UPDATE '+table+' SET '+field+"='other' WHERE "+(table==='runtime_tasks'?'id':'task_id')+'=?').run(id);
        expect((await s.call(path)).status).toBe(404);
      }finally{lab.db.exec('ROLLBACK TO foreign_scope; RELEASE foreign_scope');}
    }
  }finally{await kit.close();}
});

it('checks the tab session again after waiting, without returning a late reply to a revoked reader',async()=>{
  const kit=await held(),{session:s,send,release}=kit;
  try{
    const id=await send(3);
    const issue=()=>s.devBrowser.redeem(s.devBrowser.issue())!.token;
    const token=issue(),url=origin+routes+watch(id+'.0');
    const headers={...s.headers,authorization:'Bearer rundo-owner-'+token};
    const readers=Array.from({length:4},()=>s.runtime.app.request(url,{headers}));
    expect((await s.runtime.app.request(url,{headers})).status).toBe(429);
    for(let i=0;i<16;i++)issue();
    await release(3);
    for(const res of await Promise.all(readers)){
      expect(res.status).toBe(401);
      expect(await res.text()).not.toContain('回复');
    }
    const fresh=await s.call(watch(id+'.0'));
    expect(fresh.status).toBe(200);expect(await fresh.text()).toContain('回复 3');
  }finally{await kit.close();}
});

it('reports a missing local handle after restart without granting another execution or a false terminal state',async()=>{
  const kit=await held(),{lab,session,send,config}=kit;
  try{
    const id=await send(4);
    await session.close();
    const next=await lab.start(config);
    try{
      await next.runtime.pump();
      expect((await next.get('/'+id)).task).toMatchObject({state:'running',localPhase:'unconfirmed'});
      expect((await next.get(watch(id+'.0'))).items[0]).toMatchObject({state:'running',localPhase:'unconfirmed',chunks:[]});
      expect((await readFile(join(lab.dir,'wire'),'utf8')).match(/prompt-Burst-4/g)).toHaveLength(1);
      expect(lab.db.prepare('SELECT COUNT(*) AS n FROM runtime_final_receipts').get()).toEqual({n:0});
    }finally{await next.close();}
  }finally{await kit.close();}
});
