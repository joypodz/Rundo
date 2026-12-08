import {createHash,timingSafeEqual} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {Hono} from 'hono';
import {runtimeHtml,runtimeCss,runtimeJs} from '@rundo/web/runtime-assets';
import type {Principal} from '@rundo/protocol';
import {SqliteRuntimeFollowups} from '@rundo/db/runtime-followups';
import {SqliteRuntimeLedger} from '@rundo/db/runtime-ledger';
import type {SqliteTunnelStore} from '@rundo/db/tunnel-store';
import {createLocalAcpWorker} from './local-acp-worker.ts';
import {makeRuntimeTaskRoutes} from './runtime-task-routes.ts';
import {makeSqliteTunnelRoutes} from './tunnel-sqlite.ts';
import {createRuntimeReadApprovals} from './runtime-read-approvals.ts';
import {createRuntimeSessionMcp} from './runtime-session-mcp.ts';

type Hooks=Parameters<typeof createLocalAcpWorker>[2];
type Options=Readonly<{db:DatabaseSync;driverId:string;owner:Principal;ownerToken:string;hooks:Hooks;
  tunnel?:SqliteTunnelStore;clock?:()=>number;enableReadReview?:boolean;orchestration?:Readonly<{workspace:string}>}>;
const ownerHeaderPrefix='Bearer rundo-owner-';
const hex=/^[a-f0-9]{64}$/;
const digest=(value:string)=>createHash('sha256').update(value).digest();

/** Production composition root; the host owns the DB, listener and wake schedule. */
export function createRuntimeApp(options:Options){
  const {ownerToken,driverId,db,hooks,tunnel,clock}=options;
  if(!hex.test(ownerToken)||!options.owner.actor||!options.owner.tenant)throw Error('运行端授权配置无效');
  const owner=Object.freeze({tenant:options.owner.tenant,actor:options.owner.actor});
  const expected=digest(ownerToken);
  const ledger=new SqliteRuntimeLedger(db,clock);
  const followups=new SqliteRuntimeFollowups(db,ledger,clock);
  const readApprovals=options.enableReadReview===true?createRuntimeReadApprovals(owner.actor,clock):undefined;
  const sessions=options.orchestration?createRuntimeSessionMcp(ledger,undefined,followups):undefined;
  const app=new Hono();
  let localOrigin:string|undefined;
  let closed=false;
  let pumping:Promise<number>|undefined;
  app.onError((_error,c)=>c.json({error:'Rundo 运行端暂不可用'},503));
  app.use('*',async(c,next)=>{
    if(closed)return c.json({error:'Rundo 运行端已关闭'},503);
    return next();
  });
  app.get('/healthz',c=>c.json({ok:true}));
  app.use('/runtime/*',async(c,next)=>{
    c.header('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'");
    c.header('Referrer-Policy','no-referrer');
    c.header('X-Content-Type-Options','nosniff');
    c.header('Cache-Control','no-store');
    return next();
  });
  app.get('/runtime',c=>c.redirect('/runtime/'));
  app.get('/runtime/',c=>c.html(runtimeHtml));
  app.get('/runtime/runtime.css',c=>c.body(runtimeCss,200,{'Content-Type':'text/css; charset=utf-8'}));
  app.get('/runtime/runtime.js',c=>c.body(runtimeJs,200,{'Content-Type':'text/javascript; charset=utf-8'}));
  app.route('/',makeRuntimeTaskRoutes({driverId,ledger,readApprovals,followups,orchestration:options.orchestration,async authenticate(request){
    // Owner requests and device leases use distinct credential formats and cannot be confused.
    const header=request.headers.get('authorization')??'';
    const present=header.startsWith(ownerHeaderPrefix)?header.slice(ownerHeaderPrefix.length):'';
    if(!hex.test(present)||!timingSafeEqual(expected,digest(present)))return undefined;
    return owner;
  }}));
  if(tunnel)app.route('/',makeSqliteTunnelRoutes(tunnel));
  if(sessions)app.route('/',sessions.app);
  const {worker,acceptsNewRun,close:closeWorker}=createLocalAcpWorker(ledger,driverId,{...hooks,
    followups:(run,externalId,actor)=>actor?{
      claim:()=>followups.claim(actor,run.runId,externalId),
      settle:(id,insertedId)=>{
        if(!followups.settle(actor,run.runId,externalId,id,insertedId))throw Error('后续消息回执未确认');
      },
    }:undefined,
    bindSessionMcp:(actor,id,stillGranted)=>localOrigin?sessions?.bind(actor,id,localOrigin,stillGranted):undefined,
    reviewReadPermission:readApprovals?.review??hooks.reviewReadPermission,
    onText(event){
    ledger.appendOutput(owner,event.runId,event.externalId,event.messageId,event.text);
    hooks.onText(event);
  },finalReceipt(run,externalId,status,actor){
    if(!actor||!ledger.recordFinal(actor,run.runId,externalId,status))throw Error('终态回执未确认');
    hooks.finalReceipt?.(run,externalId,status,actor);
  }});
  function pump(){
    if(closed)return Promise.resolve(0);
    pumping??=(async()=>{
      let processed=0;
      for(const {tenant,actor,id,starts} of ledger.due(driverId,16,acceptsNewRun())){
        if(closed)break;
        // Capacity can change during a batch. Avoid a durable start claim the driver cannot accept.
        if(starts&&!acceptsNewRun())continue;
        const scope={tenant,actor};
        if(!ledger.applyFinal(scope,id))await worker.tick(scope,id);
        ++processed;
      }
      return processed;
    })().finally(()=>{pumping=undefined;});
    return pumping;
  }
  let cleanup:Promise<void>|undefined;
  function close(){
    if(cleanup)return cleanup;
    // Stop taking work before terminating the driver; the host closes SQLite after this resolves.
    closed=true;
    readApprovals?.close();sessions?.close();
    return cleanup=(async()=>{
      try{await closeWorker();}finally{await pumping?.catch(()=>undefined);}
    })();
  }
  function bindLoopback(origin:string){
    if(localOrigin||!/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(origin))throw Error('运行端地址无效');
    localOrigin=origin;
  }
  return Object.freeze({app,pump,close,bindLoopback});
}
