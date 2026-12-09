import {DatabaseSync} from 'node:sqlite';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {SqliteTunnelStore} from '../../packages/db/src/tunnel/sqlite.ts';

const scope={nodeId:'fixture-node',leaseId:'lease-current'};
const other={nodeId:'fixture-other',leaseId:'lease-current'};
const token='a'.repeat(64);

it('holds exact bounded receipts across restart, never reads another lease, and cannot revive a revoked or expired token',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-tunnel-receipts-'));
  const path=join(dir,'tunnel.sqlite');
  let db=new DatabaseSync(path),now=1000;
  try{
    let store=new SqliteTunnelStore(db,()=>now);
    store.grant(scope,token);store.grant(other,'b'.repeat(64));
    expect(store.authenticate('Bearer '+token)).toMatchObject(scope);
    expect(store.authenticate('Bearer '+'c'.repeat(64))).toBeUndefined();
    expect(JSON.stringify(db.prepare('SELECT token_hash FROM tunnel_leases').all())).not.toContain(token);
    expect(store.append(scope,'TASK_DISPATCH','task-one')).toBe(1);
    expect(store.append(scope,'TASK_STEER','task-one')).toBe(2);
    expect(store.after(scope,1)?.map(x=>x.seq)).toEqual([2]);
    expect(store.after(other,0)).toEqual([]);
    const first={seq:1,kind:'accepted' as const,taskId:'task-one'};
    expect(store.accept(other,[first])).toBeUndefined();
    expect(store.accept(scope,[first,{seq:2,kind:'finished',taskId:'unknown'}])).toBeUndefined();
    expect(store.accept(scope,[first])).toBe(1);
    db.close();db=new DatabaseSync(path);store=new SqliteTunnelStore(db,()=>now);
    expect(store.accept(scope,[first])).toBe(1);
    expect(store.accept(scope,[{...first,kind:'finished'}])).toBeUndefined();
    expect(store.accept(scope,[first,{...first,seq:2,kind:'finished'}])).toBeUndefined();
    expect(store.accept(scope,[{...first,seq:2,kind:'finished'}])).toBe(2);
    expect(store.revoke(other)).toBe(true);
    expect(store.after(other,0)).toBeUndefined();
    const granted=store.authenticate('Bearer '+token)!;
    now=181_000;
    expect(granted.valid()).toBe(false);
    store.purgeExpired();
    expect(db.prepare('SELECT COUNT(*) AS total FROM tunnel_commands').get()?.total).toBe(0);
    expect(db.prepare('SELECT COUNT(*) AS total FROM tunnel_events').get()?.total).toBe(0);
    now=1500;
    expect(()=>store.grant(scope,token)).toThrow();
    expect(store.authenticate('Bearer '+token)).toBeUndefined();
    expect(store.after(scope,0)).toBeUndefined();
  }finally{db.close();await rm(dir,{recursive:true,force:true});}
});

it('feeds the authenticated tunnel client from SQLite and returns a stable replay receipt',async()=>{
  const {makeSqliteTunnelRoutes}=await import('../../apps/server/src/gateway/tunnel-sqlite.ts');
  const {tunnelClient}=await import('../../apps/cli/src/daemon/sse-post-client.ts');
  const db=new DatabaseSync(':memory:'),store=new SqliteTunnelStore(db,()=>1000);
  try{
    store.grant(scope,token);
    store.append(scope,'TASK_DISPATCH','task-one');
    const app=makeSqliteTunnelRoutes(store);
    const request=(input:string|Request|URL,init?:RequestInit)=>Promise.resolve(app.fetch(new Request(input,init)));
    const client=tunnelClient('https://fixture.invalid',scope,token,request);
    const received=client.stream(0);
    expect((await received.next()).value).toMatchObject({seq:1,taskId:'task-one',...scope});
    await received.return(undefined);
    expect(await client.post([{seq:1,kind:'accepted',taskId:'task-one'}])).toEqual({acceptedThrough:1});
    expect(await client.post([{seq:1,kind:'accepted',taskId:'task-one'}])).toEqual({acceptedThrough:1});
    store.revoke(scope);
    await expect(client.post([{seq:2,kind:'finished',taskId:'task-one'}])).rejects.toThrow();
  }finally{db.close();}
});
