import {Hono,type Context,type Env} from 'hono';
import {WebChannelSource,type Principal} from '@rundo/protocol';
import {z} from 'zod';
import type {MockHandoffAttention} from './cloud-runner/mock-leases.ts';
const webAssetsMode=process.env.RUNDO_WEB_ASSETS??'source';
if(webAssetsMode!=='source'&&webAssetsMode!=='built')throw Error('RUNDO_WEB_ASSETS 必须为 source 或 built');
const builtAssets='@rundo/web/built-assets';
// The explicit build mode never falls back to serving a different asset set.
const {makeWebScript,webHtml,webCss}=webAssetsMode==='built'
  ? await import(builtAssets) as typeof import('@rundo/web/assets')
  : await import('@rundo/web/assets');
const webScript=makeWebScript(WebChannelSource);

export function webChannel(){
  const app=new Hono();
  for(const [path,type,value] of [
    ['/web','text/html; charset=utf-8',webHtml],
    ['/web.css','text/css; charset=utf-8',webCss],
    ['/web.js','text/javascript; charset=utf-8',webScript],
  ] as const)app.get(path,c=>{
    c.header('Content-Type',type);
    c.header('Cache-Control','no-store');
    c.header('X-Content-Type-Options','nosniff');
    c.header('Referrer-Policy','no-referrer');
    c.header('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
    return c.body(value);
  });
  return app;
}


const webTaskFilter=z.enum(['all','approval','active','finished']);
type WebRows=ReadonlyArray<Record<string,unknown>>;
type WebFeed={webInbox(who:Principal):WebRows|Promise<WebRows>;webTasks(who:Principal,after:string,filter:z.infer<typeof webTaskFilter>):ReadonlyArray<Record<string,unknown>>|
  Promise<ReadonlyArray<Record<string,unknown>>>};
export function webTaskFeed<E extends Env>(who:(c:Context<E>)=>Principal,store:WebFeed,pending?:(who:Principal)=>WebRows,
  scheduleAttention?:(who:Principal)=>{scheduled:number;observePending:number},
  handoffAttention?:(who:Principal)=>MockHandoffAttention[]){
  const app=new Hono<E>();
  app.get('/v1/web/inbox',async c=>{
    try{
      const owner=who(c),rows=await store.webInbox(owner);
      const groups=['human_required','running','info'].map((attention,index)=>{
        const bucket=rows.filter(row=>row.priority===index);
        return {attention,hasMore:bucket.length>10,tasks:bucket.slice(0,10).map(({id,state,approval,child,recovering})=>({id,state,approval,...(child===1?{child:true}:{}),...(recovering===1?{reason:'recovery'}:{})}))};
      });
      const planRows=pending?.(owner)??[];
      const pendingPlans=planRows.slice(0,10).map(({id,revision})=>({id,revision}));
      return c.json({groups,pendingPlans,hasMorePlans:planRows.length>10,...(scheduleAttention?{schedules:scheduleAttention(owner)}:{}),
        ...(handoffAttention?{mockHandoffs:handoffAttention(owner)}:{})});
    }catch{return c.json({error:'暂时无法读取注意力收件箱'},503);}
  });
  app.get('/v1/web/tasks',async c=>{
    const cursor=c.req.query('after')??'',filter=webTaskFilter.safeParse(c.req.query('filter')??'all');
    if(!filter.success)return c.json({error:'无效任务筛选'},400);
    if(cursor&&!z.uuid().safeParse(cursor).success)return c.json({error:'无效任务游标'},400);
    try{
      const rows=await store.webTasks(who(c),cursor,filter.data),tasks=rows.slice(0,30);
      return c.json({tasks,nextAfter:rows.length>30?tasks.at(-1)?.id??null:null});
    }catch{return c.json({error:'暂时无法读取 Web 任务记录'},503);}
  });
  return app;
}
