import {it,expect,vi} from 'vitest';
import {createConnection} from 'node:net';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {join} from 'node:path';
import {mkdtemp,realpath,rm,mkdir} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {desktopPairing,desktopPairMs,desktopViewMs,desktopRequest,desktopTargets} from '../../packages/core/src/session/desktop.ts';
import {createDevBrowserAccess} from '../../apps/server/src/security/local-acceptance.ts';
import {pairDesktop} from '../../apps/server/src/terminal/desktop.ts';
import {directoryLab,origin} from '../helpers/runtime-proof/directory.ts';

it('expires a pair after five failures or two minutes, expires a view after 30 minutes and rejects commands beyond the view',()=>{
  let now=0;
  const policy=()=>desktopPairing(()=>now);
  const failed=policy(),expired=policy(),valid=policy();
  for(let i=0;i<5;i++)expect(failed.accept(false)).toBe(false);
  expect(failed.accept(true)).toBe(false);
  expect(expired.allow({type:'status'})).toBe(false);
  now=desktopPairMs-1;expect(valid.accept(true)).toBe(true);
  expect(valid.accept(true)).toBe(false);
  expect(valid.allow({type:'open'})).toBe(true);
  expect(valid.allow({type:'open'})).toBe(false);
  now++;expect(expired.accept(true)).toBe(false);
  now+=desktopViewMs;expect(valid.allow({type:'status'})).toBe(false);
  for(const request of [[],null,{type:'approve'},{type:'status',token:true},{type:'open',url:'https://invalid.invalid'},
    {type:'open',target:'feedface'},{type:'open',target:randomUUID()},{type:'open',target:'a'.repeat(32),draft:'text'},
    {type:'status',targets:true,id:randomUUID()},{type:'status',targets:'true'},
    {type:'open',draft:'\ud800'},{type:'open',draft:'文'.repeat(4001)},{type:'open',draft:''},{type:'open',draft:'text',submit:true}])
    expect(desktopRequest(request)).toBeUndefined();
});

it('does not use short task ids for navigation, expires old rows and separates simultaneous views',()=>{
  const keys=()=>randomUUID().replaceAll('-','');
  const a=desktopTargets(keys),b=desktopTargets(keys);
  const ids=[1,2].map(n=>'feedface-1234-1234-1234-00000000000'+n);
  const first=a.capture(key=>ids.map(key));
  expect(first[0]).not.toBe(first[1]);
  expect(a.find(first[1]!)).toBe(ids[1]);
  expect(a.find('feedface')).toBeUndefined();
  expect(b.capture(key=>ids.map(key))).not.toEqual(first);
  expect(b.find(first[1]!)).toBeUndefined();
  expect(a.capture(key=>ids.slice().reverse().map(key))).toEqual(first.slice().reverse());
  expect(a.capture(key=>ids.slice(0,1).map(key))).toEqual(first.slice(0,1));
  expect(a.find(first[1]!)).toBeUndefined();
  expect(a.capture(key=>ids.map(key))[1]).not.toBe(first[1]);
  a.clear();expect(a.find(first[0]!)).toBeUndefined();
  expect(()=>a.capture(key=>Array.from({length:41},()=>key(randomUUID())))).toThrow('活动列表无效');
  expect(()=>desktopTargets(()=>'a'.repeat(32)).capture(key=>ids.map(key))).toThrow('活动标识无效');
});

it('binds one local browser redemption to the currently selected task and never combines it with a draft',()=>{
  const access=createDevBrowserAccess(),id=randomUUID(),select=vi.fn(()=>id as string|undefined);
  expect(()=>access.issueDesktop('draft',select)).toThrow();
  const code=access.issueDesktop(undefined,select);
  expect(code).not.toContain(id);
  expect(access.redeem(code)).toEqual({token:expect.any(String),sample:false,fake:false,desktopTask:id});
  expect(access.redeem(code)).toBeUndefined();
  expect(select).toHaveBeenCalledTimes(1);
  const other=access.issueDesktop(undefined,select);
  select.mockReturnValueOnce(undefined);
  expect(access.redeem(other)).toBeUndefined();
  expect(access.redeem(other)).toBeUndefined();
  const stopped=access.issueDesktop(undefined,()=>{throw Error('session changed');});
  expect(access.redeem(stopped)).toBeUndefined();
});

it('keeps terminal login and a single-use draft grant separate, including revocation and expiry',()=>{
  let now=0;
  const access=createDevBrowserAccess(false,()=>now),terminal=access.issue(),draft='PRIVATE_FIXTURE';
  const stale=access.issueDesktop(draft),active=access.issueDesktop(draft);
  expect(stale).not.toContain(draft);
  expect(access.redeem(stale)).toBeUndefined();
  expect(access.redeem(active)).toMatchObject({desktopDraft:draft});
  expect(access.redeem(active)).toBeUndefined();
  const revoked=access.issueDesktop(draft);access.revokeDesktop();
  expect(access.redeem(revoked)).toBeUndefined();
  expect(access.redeem(terminal)).not.toHaveProperty('desktopDraft');
  const late=access.issueDesktop(draft);
  now+=300_000;expect(access.redeem(late)).toBeUndefined();
});

it.skipIf(!process.getuid)('serves one Unix client after manual pairing and closes the listener on disconnect',async()=>{
  const home=await mkdtemp(join(await realpath('/tmp'),'rdpair-'));
  const received=vi.fn(),closed=vi.fn(),activity=vi.fn(()=>[{ref:'feedface'}]);
  const host=await pairDesktop({activity,closed,open:received},home);
  const path=join(home,'.rundo-desktop','view-'+host.code.slice(0,4)+'.sock');
  const peer=async()=>{
    const socket=createConnection(path);
    const lines=createInterface({input:socket})[Symbol.asyncIterator]();
    await once(socket,'connect');
    return {socket,async send(line:string){
      socket.write(line+'\n');
      const result=await lines.next();
      return result.done?undefined:JSON.parse(result.value);
    }};
  };
  try{
    expect(host.code).toMatch(/^\d{12}$/);expect(activity).not.toHaveBeenCalled();
    const wrong=await peer();
    expect(await wrong.send('00000000')).toEqual({ok:false});
    wrong.socket.destroy();expect(received).not.toHaveBeenCalled();
    const p=await peer();
    try{
      expect(await p.send(host.code.slice(4))).toEqual({ok:true});
      expect(activity).not.toHaveBeenCalled();
      expect(await p.send('{"type":"status"}')).toEqual({ok:true,items:[{ref:'feedface'}]});
      expect(await p.send('{"type":"approval"}')).toEqual({ok:false});
      expect(await p.send('{"type":"open","draft":"synthetic","submit":true}')).toEqual({ok:false});
      expect(received).not.toHaveBeenCalled();
      expect(await p.send('{"type":"open","draft":"synthetic"}')).toEqual({ok:true});
      expect(received).toHaveBeenCalledExactlyOnceWith('synthetic');
    }finally{p.socket.destroy();}
    await vi.waitFor(()=>expect(closed).toHaveBeenCalledTimes(1));
    await expect(once(createConnection(path),'connect')).rejects.toMatchObject({code:expect.stringMatching(/ENOENT|ECONNREFUSED/)});
  }finally{host.close();await rm(home,{recursive:true,force:true});}
});

it.skipIf(!process.getuid)('refuses a shared bridge directory',async()=>{
  const home=await mkdtemp(join(await realpath('/tmp'),'rdmode-'));
  try{
    const root=join(home,'.rundo-desktop');await mkdir(root);
    const {chmod}=await import('node:fs/promises');await chmod(root,0o755);
    await expect(pairDesktop({activity(){},closed(){},open(){}},home)).rejects.toThrow();
  }finally{await rm(home,{recursive:true,force:true});}
});

it('presents only direct root Web task state and exchanges a grant only on the bound local browser origin',async()=>{
  const lab=await directoryLab(),s=await lab.start();
  try{
    s.runtime.bindLoopback(origin);
    const keys:string[]=[];
    for(let i=0;i<6;i++){
      const {task}=await (await s.call('',{messageId:randomUUID(),text:'PRIVATE_FIXTURE'})).json();
      keys.push(task.id);
    }
    lab.db.prepare("UPDATE runtime_tasks SET actor='else' WHERE id=?").run(keys[1]);
    lab.db.prepare("UPDATE runtime_tasks SET tenant='else' WHERE id=?").run(keys[2]);
    lab.db.prepare("UPDATE runtime_tasks SET thread='other' WHERE id=?").run(keys[3]);
    lab.db.prepare("UPDATE runtime_tasks SET channel='slack' WHERE id=?").run(keys[4]);
    lab.db.prepare("UPDATE runtime_session_nodes SET workspace='other' WHERE task_id=?").run(keys[5]);
    expect(s.runtime.desktopActivity?.()).toEqual([{ref:keys[0].slice(0,8),state:'queued',attention:'task',stopping:false}]);
    const code=s.devBrowser.issueDesktop('PRIVATE_FIXTURE');
    const exchange=(from:string)=>s.runtime.app.request(origin+'/v1/runtime/dev/connect',{method:'POST',
      headers:{origin:from,'content-type':'application/json','sec-fetch-site':'same-origin'},body:JSON.stringify({code})});
    expect((await exchange('https://other.invalid')).status).toBe(403);
    const ok=await exchange(origin);
    expect(ok.headers.get('cache-control')).toBe('no-store');
    const value=await ok.json();expect(value.desktopDraft).toBe('PRIVATE_FIXTURE');expect(value.token).not.toBe(s.host.ownerToken);
    expect((await exchange(origin)).status).toBe(409);
    expect([await lab.primary(),await lab.other()]).toEqual([[],[]]);
    expect(lab.db.prepare('SELECT count(*) AS n FROM runtime_tasks').get()?.n).toBe(6);
    await s.close();expect(()=>s.runtime.desktopActivity?.()).toThrow();
  }finally{await s.close();await lab.close();}
});
