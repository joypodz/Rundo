import { serve } from '@hono/node-server';
import { timingSafeEqual } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { resolve,join } from 'node:path';
import { Ledger, MockDevices } from '@rundo/db';
import { MockDriver } from '@rundo/agent-drivers/mock';
import { ControlPlane } from './control-plane.ts';
import { makeApp } from './app.ts';

process.umask(0o077);
const secret=process.env.RUNDO_PREVIEW_TOKEN;
if(!secret || secret.length<32)throw new Error('本地预览需要至少 32 字符的 RUNDO_PREVIEW_TOKEN');
const port=Number(process.env.PORT||8787);
if(!Number.isInteger(port)||port<1||port>65535)throw new Error('无效端口');
const path=resolve(process.env.RUNDO_DATA_DIR||'.rundo-local');
await mkdir(path,{recursive:true,mode:0o700});
const dbPath=join(path,'ledger.sqlite');
const db=new Ledger(dbPath);
const devices=new MockDevices(dbPath);
const mock=new MockDriver();
const plane=new ControlPlane(db,mock,'preview-mock',process.env.RUNDO_PREVIEW_APPROVAL==='1'?()=>900_000:undefined,true);
const expected=Buffer.from('Bearer '+secret);
const app=makeApp(plane,request=>{
  const got=Buffer.from(request.headers.get('authorization')||'');
  return got.length===expected.length && timingSafeEqual(got,expected)?{tenant:'preview',actor:'owner'}:undefined;
},devices);
const server=serve({fetch:app.fetch,hostname:'127.0.0.1',port},()=>console.log('Rundo local Mock API ready'));
let active:Promise<void>|undefined;
let cursor='';
let closing=false;
const timer=setInterval(()=>{
  if(active||closing)return;
  active=(async()=>{
    const rows=db.runnable(cursor);
    cursor=rows.at(-1)?.id??'';
    for(const {id,...who} of rows){
      const task=await plane.tick(who,id);
      if(task?.externalId && mock.executions.has(task.externalId)){
        const remote=await mock.getStatus(task.externalId);
        if(remote.state==='running')mock.finish(task.externalId,task.state==='cancel_requested'?'cancelled':'succeeded');
      }
    }
  })().catch(()=>{console.error('Rundo Mock tick failed');}).finally(()=>{active=undefined;});
},200);
const stop=()=>{
  if(closing)return;
  closing=true;clearInterval(timer);
  server.close(async()=>{await active;devices.close();db.close();});
};
process.once('SIGTERM',stop);
process.once('SIGINT',stop);
