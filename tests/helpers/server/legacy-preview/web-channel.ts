import {Hono,type Context,type Env} from '../../../../apps/server/test-dependencies.ts';
import {readFile} from 'node:fs/promises';
import {WebChannelSource,type Principal} from '../../../../apps/server/test-dependencies.ts';
import {z} from '../../../../apps/server/test-dependencies.ts';
import type {MockHandoffAttention} from './cloud-runner/mock-leases.ts';
const webAssetsMode=process.env.RUNDO_WEB_ASSETS??'source';
if(webAssetsMode!=='source'&&webAssetsMode!=='built')throw Error('RUNDO_WEB_ASSETS 必须为 source 或 built');
// The explicit build mode never falls back to serving a different asset set.
const builtMode=webAssetsMode==='built';
const registry=await import('../../../../apps/server/test-web-assets.ts');
const built=builtMode?registry.builtPreviewAssets():undefined;
const {makeWebScript,webPage,webCss}=built?await built.assets:registry;
const webScript=makeWebScript(WebChannelSource,builtMode);
// Fixed packaged paths only, never derived from a request.
const inboxScript=built?await readFile(built.inbox,'utf8'):undefined;
const themeCss=built?await readFile(built.theme,'utf8'):undefined;
const jsType='text/javascript; charset=utf-8';

export function webChannel(){
  const app=new Hono();
  const files:[string,string,string][]=[
    ['/chat','text/html; charset=utf-8',registry.agentChatHtml(false)],
    ['/chat.css','text/css; charset=utf-8',registry.agentChatCss],
    ['/chat.js',jsType,registry.agentChatScript(false)],
    ['/web','text/html; charset=utf-8',webPage(builtMode)],
    ['/web.css','text/css; charset=utf-8',webCss],
    ['/web.js',jsType,webScript],
  ];
  app.get('/',c=>c.redirect('/chat'));
  if(inboxScript!==undefined)files.push(['/web-inbox.js',jsType,inboxScript]);
  if(themeCss!==undefined)files.push(['/web-theme.css','text/css; charset=utf-8',themeCss]);
  for(const [path,type,value] of files)app.get(path,c=>{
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
