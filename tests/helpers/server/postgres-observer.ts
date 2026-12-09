import {serve} from '../../../apps/server/test-dependencies.ts';
import {timingSafeEqual} from 'node:crypto';
import {createRequire} from 'node:module';
import {Hono} from './dependencies.ts';
import {z} from 'zod';
import type {Queryable} from '../../../packages/db/src/postgres/queryable.ts';
import {isLocalPreviewRequest} from '../../../apps/server/src/security/loopback.ts';
import type {StorageConfig} from './postgres-preview-config.ts';

const owner={tenant:'preview',actor:'owner'};
const taskState=z.enum(['queued','submitting','running','cancel_requested','succeeded','failed','cancelled']);
const gateState=z.enum(['pending','approved','rejected','expired','withdrawn']);
const metadata=z.object({id:z.uuid(),state:taskState,approval:gateState.nullable(),events:z.array(z.object({
  seq:z.number().int().positive(),kind:z.enum(['approval','state','snapshot']),state:z.union([taskState,gateState]),
})).max(51)});
const html=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Rundo PostgreSQL 只读观察</title>
<main><h1>PostgreSQL 只读观察</h1>
<p>与唯一写入实例核对状态。不接单、不审批、不停止任务，也不会启动执行器。</p>
<form id="inspect" autocomplete="off">
<label for="token">观察令牌</label><input id="token" type="password" autocomplete="off">
<label for="task">任务 ID</label><input id="task" maxlength="36" required spellcheck="false">
<button type="submit">读取状态</button><button id="lock" type="button">清空与锁定</button>
</form><p id="feedback" role="status"></p><pre id="details"></pre>
</main><script src="/observer.js" defer></script></html>`;
const script=String.raw`
const by=id=>document.getElementById(id),form=by('inspect'),input=by('token'),task=by('task'),
  details=by('details'),feedback=by('feedback');
let credential='',active;
function clear(){active?.abort();active=undefined;details.textContent='';feedback.textContent='';}
function lock(){clear();credential=input.value=task.value='';}
by('lock').addEventListener('click',lock);
window.addEventListener('pagehide',lock);
task.addEventListener('input',clear);
input.addEventListener('input',()=>{clear();credential='';});
form.addEventListener('submit',async event=>{
  event.preventDefault();clear();
  const id=task.value.trim();
  if(!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id))return;
  const secret=input.value||credential;input.value='';
  if(!/^[a-f0-9]{64}$/.test(secret))return;
  const run=new AbortController();active=run;feedback.textContent='正在读取…';
  const current=()=>active===run&&task.value.trim()===id;
  const timer=setTimeout(()=>run.abort(),3500);
  try{
    const response=await fetch('/v1/observer/tasks/'+id,{
      method:'GET',signal:run.signal,cache:'no-store',credentials:'omit',redirect:'error',
      headers:{authorization:'Bearer '+secret},
    });
    if(!response.ok||!response.headers.get('content-type')?.startsWith('application/json')){
      if(current()&&response.status===401)credential='';
      throw Error('status');
    }
    const result=await response.json();
    if(!current()||run.signal.aborted||result?.readOnly!==true||result?.task?.id!==id||!Array.isArray(result.events)||
      result.events.length>50)throw Error('response');
    credential=secret;
    details.textContent=JSON.stringify(result,null,2);feedback.textContent='只读状态。';
  }catch{if(current())feedback.textContent='未取得状态，请核对令牌和任务。';}
  finally{clearTimeout(timer);if(active===run)active=undefined;}
});
`;

export function postgresObserverApp(db:Queryable,token:string){
  if(!/^[a-f0-9]{64}$/.test(token))throw Error('只读观察需要独立的 64 位十六进制令牌。');
  const expected=Buffer.from('Bearer '+token),app=new Hono();
  app.use('*',async(c,next)=>{
    c.header('Cache-Control','no-store');
    c.header('X-Content-Type-Options','nosniff');
    c.header('Referrer-Policy','no-referrer');
    c.header('Content-Security-Policy',"default-src 'none'; script-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
    if(c.req.method!=='GET'){c.header('Allow','GET');return c.json({error:'此实例只读'},405);}
    return next();
  });
  app.get('/health',c=>c.json({ok:true,mode:'mock-observer',storage:'postgres',readOnly:true}));
  app.get('/observer',c=>c.html(html));
  app.get('/observer.js',c=>{c.header('Content-Type','text/javascript; charset=utf-8');return c.body(script);});
  app.use('/v1/*',async(c,next)=>{
    const got=Buffer.from(c.req.header('authorization')??'');
    if(got.length!==expected.length||!timingSafeEqual(got,expected))return c.json({error:'未授权'},401);
    return next();
  });
  app.get('/v1/observer/tasks/:id',async c=>{
    const id=z.uuid().safeParse(c.req.param('id')),raw=c.req.query('after')??'0',after=Number(raw);
    if(!id.success||!/^(0|[1-9]\d{0,9})$/.test(raw)||after>2_147_483_647)return c.json({error:'无效任务或游标'},400);
    try{
      // The worker repository is deliberately not loaded. This one SELECT exposes no task content or credential.
      const query=await db.query(`
        SELECT t.id,t.state,a.state AS approval,COALESCE((
          SELECT jsonb_agg(to_jsonb(e) ORDER BY e.seq) FROM (
            SELECT seq,kind,state FROM rundo_task_trace WHERE task_id=t.id AND seq>$4 ORDER BY seq LIMIT 51
          ) e),'[]'::jsonb) AS events
        FROM rundo_tasks t LEFT JOIN rundo_approvals a ON a.task_id=t.id
        WHERE t.tenant=$1 AND t.actor=$2 AND t.id=$3
      `,[owner.tenant,owner.actor,id.data,after]);
      if(!query.rows[0])return c.json({error:'任务不存在'},404);
      const {events:rows,...task}=metadata.parse(query.rows[0]),events=rows.slice(0,50);
      if(rows.some((row,i)=>row.seq!==after+i+1||!(row.kind==='approval'?gateState:taskState).safeParse(row.state).success))
        throw Error('invalid metadata');
      return c.json({readOnly:true,task,events,nextAfter:events.at(-1)?.seq??after,hasMore:rows.length>50});
    }catch{return c.json({error:'暂时无法读取只读状态'},503);}
  });
  return app;
}

export async function startPostgresObserver(config:Extract<StorageConfig,{kind:'postgres'}>,port:number,token:string){
  if(!/^rundo_[a-z0-9_]{1,39}$/.test(config.schema)||!Number.isInteger(port)||port<1025||port>65535||
    !/^[a-f0-9]{64}$/.test(token))throw Error('只读观察配置无效。');
  const {Pool}=createRequire(new URL('../../../apps/server/package.json',import.meta.url))('pg') as {Pool:new(options:object)=>Queryable&{
    end():Promise<void>;on(event:'error',callback:()=>void):void;
  }};
  const pool=new Pool({connectionString:config.url,max:3,connectionTimeoutMillis:3000,statement_timeout:3000,
    options:'-c search_path='+config.schema+' -c default_transaction_read_only=on'});
  pool.on('error',()=>{});
  try{
    const ready=await pool.query<{ready:boolean}>(`
      SELECT current_setting('transaction_read_only')='on' AND current_schema()=$1 AND
      to_regclass($1||'.rundo_tasks') IS NOT NULL AND to_regclass($1||'.rundo_approvals') IS NOT NULL AND
      to_regclass($1||'.rundo_task_trace') IS NOT NULL AS ready
    `,[config.schema]);
    if(!ready.rows[0]?.ready)throw Error('missing readonly schema');
  }catch{
    await pool.end().catch(()=>{});
    throw Error('无法连接已初始化的 PostgreSQL 只读观察 schema。没有迁移或启动写入实例。');
  }
  const app=postgresObserverApp(pool,token);
  const server=serve({hostname:'127.0.0.1',port,fetch:(request,...rest)=>isLocalPreviewRequest(request,port)?
    app.fetch(request,...rest):new Response('This observer only accepts direct local requests.',{status:403})},
  ()=>console.log('Rundo PostgreSQL read-only observer ready'));
  let closing=false;
  const close=()=>{
    if(closing)return;
    closing=true;
    server.close(()=>void pool.end().catch(()=>{}));
  };
  server.once('error',()=>{console.error('无法启动 PostgreSQL 只读观察端口。');process.exitCode=1;close();});
  process.once('SIGINT',close);process.once('SIGTERM',close);
}
