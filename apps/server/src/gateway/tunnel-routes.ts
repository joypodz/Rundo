import {deviceEventKinds,deviceTunnelCommandKinds} from '@rundo/protocol';
import {randomBytes} from 'node:crypto';
import {Hono} from 'hono';
import {bodyLimit} from 'hono/body-limit';
import {z} from 'zod';
import {setTimeout as wait} from 'node:timers/promises';
import type {TunnelLease as Lease,TunnelStore} from '@rundo/db/tunnel-store';

const key=z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/);
const seq=z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const command=z.strictObject({seq,kind:z.enum(deviceTunnelCommandKinds),taskId:key});
const event=z.strictObject({seq,kind:z.enum(deviceEventKinds),taskId:key});
const batch=z.strictObject({v:z.literal(1),nodeId:key,leaseId:key,events:z.array(event).min(1).max(16)});
type Service=Readonly<{
  authenticate(authorization:string):Promise<Lease|undefined>;
  subscribe(lease:Lease,after:number,signal:AbortSignal):Promise<AsyncIterable<z.infer<typeof command>>|undefined>;
  // Must durably accept (or idempotently recover) only this batch and exact lease.
  post(lease:Lease,events:readonly z.infer<typeof event>[]):Promise<number|undefined>;
}>;

async function bounded<T>(signal:AbortSignal,work:()=>Promise<T>){
  signal.throwIfAborted();
  let onAbort:()=>void=()=>{};
  const interrupted=new Promise<never>((_resolve,reject)=>{
    onAbort=()=>reject(Error('设备请求中断'));
    signal.addEventListener('abort',onAbort,{once:true});
  });
  try{return await Promise.race([interrupted,work()]);}
  finally{signal.removeEventListener('abort',onAbort);}
}

export function makeStoredTunnelRoutes(store:TunnelStore,interval=100){
  const app=makeTunnelRoutes({
    async authenticate(header){return store.authenticate(header);},
    async subscribe(lease,after,signal){
      const initial=await store.after(lease,after);
      if(!initial)return undefined;
      return (async function*(){
        let cursor=after,batch=initial;
        while(!signal.aborted){
          for(const item of batch){
            if(signal.aborted)return;
            cursor=item.seq;yield item;
          }
          try{await wait(interval,undefined,{signal});}catch{return;}
          const next=await store.after(lease,cursor);
          if(!next)return; // The store rechecks expiry/revocation in the command transaction.
          batch=next;
        }
      })();
    },
    async post(lease,events){return store.accept(lease,events);},
  });
  const readiness='/api/tunnel/readiness';
  const ticket=z.string().regex(/^[a-f0-9]{32}$/);
  const report=z.strictObject({v:z.literal(1),nodeId:key,leaseId:key,challenge:ticket,
    taskIds:z.array(z.uuid().refine(id=>id===id.toLowerCase())).max(32).refine(ids=>new Set(ids).size===ids.length)});
  app.use(readiness+'*',async(c,next)=>{
    c.header('Cache-Control','no-store');c.header('X-Content-Type-Options','nosniff');return next();
  });
  app.use(readiness+'*',bodyLimit({maxSize:2048,onError:c=>c.json({error:'设备就绪报告过大'},413)}));
  app.post(readiness+'/challenge',async c=>{
    try{
      const caller=await store.authenticate(c.req.header('Authorization')??'');
      if(!caller)return c.json({error:'设备未获授权'},401);
      const challenge=randomBytes(16).toString('hex');
      if(!await store.issueReadiness(caller,challenge))return c.json({error:'设备租约不可用'},409);
      return c.json({v:1,nodeId:caller.nodeId,leaseId:caller.leaseId,challenge});
    }catch{return c.json({error:'设备就绪请求未确认'},503);}
  });
  app.post(readiness,async c=>{
    try{
      const caller=await store.authenticate(c.req.header('Authorization')??'');
      if(!caller)return c.json({error:'设备未获授权'},401);
      const value=report.safeParse(await c.req.json().catch(()=>null));
      if(!value.success)return c.json({error:'设备就绪报告格式无效'},400);
      if(value.data.nodeId!==caller.nodeId||value.data.leaseId!==caller.leaseId)return c.json({error:'设备未获授权'},403);
      if(!await store.attestReadiness(caller,value.data.challenge,value.data.taskIds))return c.json({error:'设备就绪报告未确认'},409);
      return c.json({v:1,accepted:true});
    }catch{return c.json({error:'设备就绪报告未确认'},503);}
  });
  return app;
}

const valid=(lease:Lease,signal:AbortSignal)=>bounded(signal,async()=>lease.valid()).catch(()=>false);

/** Mount only with a device-token verifier and a durable, scope-bound event service. */
export function makeTunnelRoutes(service:Service){
  const app=new Hono();
  const auth=async(header:string|undefined,signal:AbortSignal)=>{
    if(!header||!/^Bearer [a-f0-9]{64}$/.test(header))return;
    try{
      return await bounded(AbortSignal.any([signal,AbortSignal.timeout(3000)]),async()=>{
        const value=await service.authenticate(header);
        if(value&&await value.valid()&&key.safeParse(value.nodeId).success&&key.safeParse(value.leaseId).success)
          return Object.freeze({nodeId:value.nodeId,leaseId:value.leaseId,valid:()=>value.valid()});
      });
    }catch{/* Do not surface provider or token details. */}
  };
  app.get('/api/tunnel/stream',async c=>{
    // Listen directly to the incoming signal before awaiting a database-backed
    // authenticator. Retain the Request until the stream closes; its signal is otherwise weakly linked.
    const request=c.req.raw,requestSignal=request.signal,cancel=new AbortController();
    const abort=()=>cancel.abort();
    requestSignal.addEventListener('abort',abort,{once:true});
    if(requestSignal.aborted)abort();
    const timeout=setTimeout(abort,30_000);
    timeout.unref?.();
    const signal=cancel.signal;
    const finish=()=>{
      clearTimeout(timeout);
      request.signal.removeEventListener('abort',abort);
      abort();
    };
    const lease=await auth(c.req.header('Authorization'),signal);
    if(!lease){finish();return c.json({error:'设备未获授权'},401);}
    const raw=c.req.header('Last-Event-ID')??'0',after=Number(raw);
    if(!/^(0|[1-9][0-9]{0,15})$/.test(raw)||!Number.isSafeInteger(after)){
      finish();return c.json({error:'设备游标无效'},400);
    }
    let input:AsyncIterable<z.infer<typeof command>>|undefined;
    try{input=await bounded(signal,()=>service.subscribe(lease,after,signal));}
    catch{finish();return c.json({error:'无法打开设备流'},503);}
    if(!input||!await valid(lease,signal)){finish();return c.json({error:'设备游标需要重新同步'},409);}
    const iterator=input[Symbol.asyncIterator]();
    let cursor=after,remaining=128,closed=false;
    const close=()=>{
      if(closed)return;
      closed=true;finish();
      void Promise.resolve().then(()=>iterator.return?.()).catch(()=>{});
    };
    const stream=new ReadableStream<Uint8Array>({
      async pull(controller){
        try{
          if(signal.aborted||!await valid(lease,signal)||remaining===0){controller.close();close();return;}
          const record=await bounded(signal,()=>iterator.next());
          if(record.done||signal.aborted||!await valid(lease,signal)){controller.close();close();return;}
          const value=command.parse(record.value);
          if(value.seq!==cursor+1)throw Error('Invalid device command sequence');
          cursor=value.seq;remaining--;
          controller.enqueue(new TextEncoder().encode('id: '+cursor+'\nevent: command\ndata: '+
            JSON.stringify({v:1,...value,nodeId:lease.nodeId,leaseId:lease.leaseId})+'\n\n'));
        }catch{controller.error(Error('设备流中断'));close();}
      },
      cancel(){close();},
    });
    return c.body(stream,200,{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
  });
  app.post('/api/tunnel/events',bodyLimit({maxSize:8192,onError:c=>c.json({error:'设备批次过大'},413)}),async c=>{
    const lease=await auth(c.req.header('Authorization'),c.req.raw.signal);
    if(!lease)return c.json({error:'设备未获授权'},401);
    const parsed=batch.safeParse(await c.req.json().catch(()=>null));
    if(!parsed.success)return c.json({error:'设备批次格式无效'},400);
    const {nodeId,leaseId,events}=parsed.data;
    const signal=AbortSignal.any([c.req.raw.signal,AbortSignal.timeout(5000)]);
    if(nodeId!==lease.nodeId||leaseId!==lease.leaseId||!await valid(lease,signal))return c.json({error:'设备未获授权'},403);
    if(events.some((value,i)=>{
      if(i===0)return false;
      const previous=events[i-1];
      return !previous||value.seq!==previous.seq+1;
    }))return c.json({error:'设备批次不连续'},409);
    try{
      const safeEvents=Object.freeze(events.map(item=>Object.freeze({...item})));
      const acceptedThrough=await bounded(signal,()=>service.post(lease,safeEvents));
      if(acceptedThrough!==events.at(-1)?.seq||!await valid(lease,signal))return c.json({error:'设备批次未确认'},409);
      return c.json({v:1,nodeId,leaseId,acceptedThrough});
    }catch{return c.json({error:'设备批次未确认'},503);}
  });
  return app;
}
