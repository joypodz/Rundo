import {createHash,randomBytes} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import {Hono} from 'hono';
import {bodyLimit} from 'hono/body-limit';
import {z} from 'zod';
import {ChildLifetimeMs,discoverSessionTools,permitsSessionTool} from '@rundo/core';
import type {Principal} from '@rundo/protocol';
import type {SqliteRuntimeFollowups} from '@rundo/db/runtime-followups';
import type {SqliteRuntimeLedger} from '@rundo/db/runtime-ledger';

const path='/v1/runtime/session-mcp';
const protocolVersion='2025-06-18';
const cap=8;
const ttl=35_000;
const sha=(token:string)=>createHash('sha256').update(token).digest('hex');
const uuid=z.uuid();
const request=z.strictObject({jsonrpc:z.literal('2.0'),id:z.union([z.string().max(128),z.number().int().safe()]).optional(),
  method:z.string().max(64),params:z.unknown().optional()});
const initialize=z.object({protocolVersion:z.string().max(30),clientInfo:z.object({
  name:z.string().min(1).max(100),version:z.string().min(1).max(40),
}),capabilities:z.record(z.string(),z.unknown())});
const call=z.object({name:z.string().max(64),arguments:z.record(z.string(),z.unknown()).optional()});
const target=z.strictObject({id:uuid});
const waitArgs=z.strictObject({ids:z.array(uuid).min(1).max(8).refine(ids=>new Set(ids).size===ids.length),seconds:z.number().int().min(1).max(10)});
const send=z.strictObject({id:uuid,requestId:uuid,prompt:z.string().trim().min(1).max(3000),mode:z.enum(['steer','queue'])});
const spawn=z.strictObject({requestId:uuid,prompt:z.string().trim().min(1).max(12_000)});
const identifier={type:'string',format:'uuid'} as const;
const promptSchema=(maxLength:number)=>({type:'string',minLength:1,maxLength,pattern:'\\S',description:'Nonblank text, at most '+maxLength+' UTF-8 bytes.'});
const tools=[
  {name:'session_read',description:'Read permitted task metadata in the current workspace tree',
    inputSchema:{type:'object',properties:{id:identifier},required:['id'],additionalProperties:false}},
  {name:'session_spawn',description:'Request a child task that requires its own owner approval',
    inputSchema:{type:'object',properties:{requestId:identifier,prompt:promptSchema(12000)},
      required:['requestId','prompt'],additionalProperties:false}},
  {name:'session_await',description:'Wait for up to ten seconds on selected descendants in this session',
    inputSchema:{type:'object',properties:{ids:{type:'array',items:identifier,minItems:1,maxItems:8,uniqueItems:true},
      seconds:{type:'integer',minimum:1,maximum:10}},required:['ids','seconds'],additionalProperties:false}},
  {name:'session_close',description:'Request cancellation of a permitted active descendant',
    inputSchema:{type:'object',properties:{id:identifier},required:['id'],additionalProperties:false}},
] as const;

const sendTool={name:'session_send',description:'Request a follow-up on an active child; it requires explicit owner approval',
  inputSchema:{type:'object',properties:{id:identifier,requestId:identifier,prompt:promptSchema(3000),
    mode:{type:'string',enum:['steer','queue']}},required:['id','requestId','prompt','mode'],additionalProperties:false}};

type Lease={who:Principal;taskId:string;expires:number;deadline:number;issued:number;initialized:boolean;ready:boolean;listed:boolean;waits:number;stillGranted:()=>boolean};
export type SessionMcpHttp=Readonly<{url:string;bearer:string}>;
export type SessionMcpBinding=Readonly<{descriptor:SessionMcpHttp;ready():boolean;close():void}>;

/** Provides a new, restricted capability per Agent. It is never the owner token. */
export function createRuntimeSessionMcp(ledger:SqliteRuntimeLedger,clock=()=>performance.now(),followups?:SqliteRuntimeFollowups,
  host?:Readonly<{renewWhileRunning:boolean;onStop?(who:Principal,task:NonNullable<ReturnType<SqliteRuntimeLedger['get']>>):void}>){
  const leases=new Map<string,Lease>();
  const app=new Hono();
  let closed=false;
  function active(lease:Lease,ids:readonly string[]=[]){
    try{if(!lease.stillGranted())return undefined;}catch{return undefined;}
    const snapshot=ledger.sessionSnapshot(lease.who,lease.taskId,ids),source=snapshot.get(lease.taskId);
    if(!source||source.cancelled||source.ending||!['submitting','running'].includes(source.state)||
      !discoverSessionTools(source).length)return undefined;
    return {source,snapshot};
  }
  function authenticate(header:string|undefined,ids:readonly string[]=[]){
    if(closed||!header||!/^Bearer rundo-session-[a-f0-9]{64}$/.test(header))return;
    const key=sha(header.slice('Bearer rundo-session-'.length));
    const lease=leases.get(key);
    const now=clock();
    const observation=lease&&Number.isFinite(now)&&lease.issued<=now&&lease.expires>now&&active(lease,ids);
    if(!lease||!observation){
      leases.delete(key);return;
    }
    return {lease,...observation};
  }
  // Only a trusted host heartbeat renews an attached, physically current run.
  // A client repeatedly calling tools/list or ping cannot extend its own permit.
  const heartbeat=host?.renewWhileRunning?setInterval(renew,10_000).unref():undefined;
  function renew(){
    const now=clock();
    if(closed||!host?.renewWhileRunning)return;
    for(const [id,lease] of leases){
      try{
        if(!Number.isFinite(now)||now<lease.issued||now>=lease.expires){leases.delete(id);continue;}
        const caller=active(lease);
        if(!caller){leases.delete(id);continue;}
        if(caller.source.active)lease.expires=Math.min(lease.deadline,now+ttl);
      }catch{leases.delete(id);}
    }
  }
  app.use(path,async(c,next)=>{
    c.header('Cache-Control','no-store');
    c.header('X-Content-Type-Options','nosniff');
    return next();
  });
  app.get(path,c=>c.body(null,405,{Allow:'POST'}));
  app.post(path,bodyLimit({maxSize:32*1024,onError:c=>c.json({error:'请求过大'},413)}),async c=>{
    const header=c.req.header('authorization');
    if(!authenticate(header))return c.json({error:'会话未获授权'},401);
    const frame=request.safeParse(await c.req.json().catch(()=>null));
    const caller=authenticate(header);
    if(!caller)return c.json({error:'会话未获授权'},401);
    const {lease,source}=caller;
    if(!frame.success)return c.json({jsonrpc:'2.0',id:null,error:{code:-32600,message:'Invalid request'}},400);
    const {id,method,params}=frame.data;
    const ok=(result:unknown)=>c.json({jsonrpc:'2.0',id,result});
    const fail=(code:number,message:string)=>c.json({jsonrpc:'2.0',id:id??null,error:{code,message}});
    const content=(value:unknown)=>ok({content:[{type:'text',text:JSON.stringify(value)}]});
    if(method==='initialize'){
      if(id===undefined||lease.initialized||!initialize.safeParse(params).success)return fail(-32602,'Invalid initialization');
      lease.initialized=true;
      return ok({protocolVersion,capabilities:{tools:{}},serverInfo:{name:'rundo-session',version:'0.1.0'}});
    }
    if(method==='notifications/initialized'&&id===undefined&&lease.initialized){
      lease.ready=true;return c.body(null,202);
    }
    if(id===undefined)return c.body(null,202);
    if(!lease.ready)return fail(-32004,'Session unavailable');
    if(method==='ping')return ok({});
    if(method==='tools/list'){
      const allowed:readonly string[]=discoverSessionTools(source);
      const available=(followups?[...tools,sendTool]:tools).filter(tool=>allowed.includes(tool.name));
      lease.listed=available.some(tool=>tool.name==='session_spawn');
      return ok({tools:available});
    }
    if(method!=='tools/call')return fail(-32601,'Method unavailable');
    const invocation=call.safeParse(params);
    if(!invocation.success||!source.active)return fail(-32004,'Session unavailable');
    const who=lease.who,load=(id:string)=>ledger.sessionNode(who,id),args=invocation.data.arguments??{};
    try{
      switch(invocation.data.name){
        case 'session_spawn':{
          const parsed=spawn.safeParse(args);
          if(!parsed.success||Buffer.byteLength(parsed.data.prompt)>12_000)return fail(-32602,'Invalid child request');
          const receipt=ledger.spawnSession(who,source.id,parsed.data.requestId,parsed.data.prompt);
          return receipt?content({id:receipt.task.id,duplicate:receipt.duplicate,state:receipt.task.state}):fail(-32004,'Child unavailable');
        }
        case 'session_send':{
          if(!followups)return fail(-32602,'Tool unavailable');
          const parsed=send.safeParse(args);
          if(!parsed.success||Buffer.byteLength(parsed.data.prompt)>3000||
            !permitsSessionTool(source,{tool:'session_send',targetId:parsed.data.id},load))
            return fail(-32004,'Child unavailable');
          const {id,requestId,mode,prompt}=parsed.data;
          const receipt=followups.offer(who,id,{requestId,mode,text:prompt});
          return receipt?content({id:receipt.item.id,state:receipt.item.state,duplicate:receipt.duplicate}):
            fail(-32004,'Follow-up unavailable');
        }
        case 'session_await':{
          const parsed=waitArgs.safeParse(args);
          if(!parsed.success)return fail(-32602,'Invalid wait request');
          const {ids,seconds}=parsed.data;
          if(lease.waits>=2)return fail(-32029,'Too many outstanding waits');
          lease.waits++;
          const deadline=clock()+seconds*1000,signal=c.req.raw.signal;
          try{
            // Recheck the lease and lineage after every wait; tasks may be cancelled concurrently.
            for(let poll=0;poll<=100;poll++){
              const current=!signal.aborted&&authenticate(header,ids);
              if(!current||current.lease!==lease)return fail(-32004,'Session unavailable');
              const {snapshot}=current;
              if(!permitsSessionTool(current.source,{tool:'session_await',targetIds:ids,seconds},id=>snapshot.get(id)))
                return fail(-32004,'Task unavailable');
              const rows=ids.map(id=>({id,state:snapshot.get(id)!.state}));
              const terminal=rows.every(task=>['succeeded','failed','cancelled'].includes(task.state));
              if(terminal||clock()>=deadline||poll===100)return content({tasks:rows,terminal});
              await sleep(Math.max(1,Math.min(100,deadline-clock(),lease.expires-clock())),undefined,{signal});
            }
          }finally{lease.waits--;}
          return fail(-32004,'Session unavailable');
        }
        case 'session_read':
        case 'session_close':{
          const parsed=target.safeParse(args),tool=invocation.data.name;
          if(!parsed.success||!permitsSessionTool(source,{tool,targetId:parsed.data.id},load))return fail(-32004,'Task unavailable');
          const task=tool==='session_close'?ledger.flagCancel(who,parsed.data.id):ledger.get(who,parsed.data.id);
          if(task&&tool==='session_close')host?.onStop?.(who,task);
          return task?content({id:task.id,state:task.state,cancellationRequested:Boolean(task.cancelPending)}):
            fail(-32004,'Task unavailable');
        }
        default:return fail(-32602,'Tool unavailable');
      }
    }catch{return fail(-32009,'Session operation unconfirmed');}
  });
  function bind(who:Principal,taskId:string,origin:string,stillGranted:()=>boolean=()=>true):SessionMcpBinding|undefined{
    if(closed||!/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(origin)||
      Number(origin.slice(origin.lastIndexOf(':')+1))>65535)return;
    const now=clock();
    if(!Number.isFinite(now))return;
    for(const [id,lease] of leases)if(lease.expires<=now||!active(lease))leases.delete(id);
    if(leases.size>=cap||[...leases.values()].some(lease=>lease.taskId===taskId))return;
    const lease:Lease={who:Object.freeze({...who}),taskId,issued:now,expires:now+ttl,deadline:now+ChildLifetimeMs,initialized:false,ready:false,listed:false,waits:0,stillGranted};
    if(!active(lease))return;
    const token=randomBytes(32).toString('hex'),key=sha(token);
    leases.set(key,lease);
    const descriptor=Object.freeze({url:origin+path,bearer:'rundo-session-'+token});
    return Object.freeze({descriptor,
      ready:()=>lease.ready&&lease.listed&&authenticate('Bearer '+descriptor.bearer)?.lease===lease,
      close:()=>{leases.delete(key);}});
  }
  return Object.freeze({app,bind,renew,close(){closed=true;clearInterval(heartbeat);leases.clear();}});
}
