import {DatabaseSync} from 'node:sqlite';
import {expect,it} from 'vitest';
import {createRuntimeApp} from '../../apps/server/src/runtime/app.ts';
import {SqliteRuntimeLedger} from '../../packages/db/src/runtime/ledger.ts';

it('persists only owner-scoped defaults and rejects stale or unavailable choices',async()=>{
  const db=new DatabaseSync(':memory:'),owner={tenant:'fixture',actor:'owner'},token='dc'.repeat(32);
  const options={db,owner,ownerToken:token,driverId:'local-acp',hooks:{async bind(){return undefined;},onText(){}}};
  let runtime=createRuntimeApp(options);
  const path='/v1/runtime/tasks/preferences';
  const request=(body?:object)=>runtime.app.request(path,{method:body?'PUT':'GET',
    headers:{authorization:'Bearer rundo-owner-'+token},body:body&&JSON.stringify(body)});
  try{
    expect((await runtime.app.request(path)).status).toBe(401);
    const original={revision:0,mode:'direct',pane:'session'};
    expect(await (await request()).json()).toEqual({preferences:original});
    expect((await request({...original,owner:'other'})).status).toBe(400);
    expect((await request({...original,mode:'orchestrate'})).status).toBe(409);
    expect((await request({...original,pane:'artifacts'})).status).toBe(409);
    const browser={...original,pane:'browser'};
    expect(await (await request(browser)).json()).toEqual({preferences:{...browser,revision:1}});
    expect((await request(original)).status).toBe(409);
    const ledger=new SqliteRuntimeLedger(db);
    expect(ledger.preferences({...owner,actor:'other'})).toEqual(original);
    expect(ledger.preferences({...owner,tenant:'other'})).toEqual(original);
    await runtime.close();runtime=createRuntimeApp(options);
    expect(await (await request()).json()).toEqual({preferences:{...browser,revision:1}});
  }finally{await runtime.close();db.close();}
});
