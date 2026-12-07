import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ApprovalStateError, EventConflictError, FollowupStateError, QueueFullError, RetryStateError, Store } from './storage/sqlite-store.ts';
import { WebChannel, toWebTask, uuid } from './channels/web-channel.ts';

const pages: Record<string,[string,string]> = {
  '/':['text/html; charset=utf-8','../web/index.html'],
  '/app.js':['text/javascript; charset=utf-8','../web/app.js'],
  '/app.css':['text/css; charset=utf-8','../web/app.css']
};
function send(res:ServerResponse,status:number,body:unknown) {
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});
  res.end(JSON.stringify(body));
}
async function payload(req:IncomingMessage) {
  const pieces:Buffer[]=[]; let size=0;
  for await (const chunk of req) {
    const b=Buffer.from(chunk); size+=b.length;
    if(size>8192) throw new Error('请求内容太长');
    pieces.push(b);
  }
  return JSON.parse(Buffer.concat(pieces).toString('utf8'));
}
export function webServer(store:Store) {
  const channel=new WebChannel(store);
  return createServer(async(req,res)=>{
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Content-Security-Policy',"default-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'");
    const path=(req.url ?? '').split('?')[0];
    if(req.method==='GET' && Object.hasOwn(pages,path)) {
      const [kind,file]=pages[path];
      if(path==='/' && !session(req)) {
        res.setHeader('Set-Cookie',`rundo_demo=${randomUUID()}; Path=/; HttpOnly; SameSite=Strict; Max-Age=86400`);
      }
      res.writeHead(200,{'Content-Type':kind});res.end(readFileSync(new URL(file,import.meta.url)));return;
    }
    if(req.method==='GET' && path==='/health') { send(res,200,{ok:true,mode:'simulated-worker'});return; }
    const key=session(req);
    if(!key) { send(res,401,{error:'请先打开验收台主页'});return; }
    if(req.method==='POST' && (req.headers['x-rundo-request']!=='1' || req.headers['sec-fetch-site']==='cross-site')) {
      send(res,403,{error:'拒绝跨站操作'});return;
    }
    if(req.method==='GET' && path==='/api/tasks') {
      send(res,200,{tasks:channel.tasks(key)});return;
    }
    if(req.method==='GET' && path==='/api/inbox') {
      send(res,200,{messages:channel.deliveries(key)});return;
    }
    if(req.method==='POST' && path==='/api/tasks') {
      try {
        const result=channel.receive(key,await payload(req));
        send(res,result.duplicate?200:201,{task:toWebTask(result.task),duplicate:result.duplicate});
      } catch(error) {
        if(res.destroyed)return;
        if(error instanceof EventConflictError)send(res,409,{error:error.message});
        else if(error instanceof QueueFullError)send(res,429,{error:error.message});
        else send(res,400,{error:'无法接收任务'});
      }
      return;
    }
    const followup=path.match(/^\/api\/tasks\/([\w-]+)\/followups$/);
    if(followup && uuid.test(followup[1])){
      if(req.method==='GET'){
        const followups=channel.followups(key,followup[1]);
        send(res,followups?200:404,followups?{followups}:{error:'找不到任务'});
        return;
      }
      if(req.method==='POST'){
        try{
          const result=channel.addFollowup(key,followup[1],await payload(req));
          send(res,result?(result.duplicate?200:201):404,result??{error:'找不到任务'});
        }catch(error){
          if(res.destroyed)return;
          if(error instanceof FollowupStateError || error instanceof EventConflictError)send(res,409,{error:error.message});
          else send(res,400,{error:'无法接收跟进'});
        }
        return;
      }
    }
    const timeline=path.match(/^\/api\/tasks\/([\w-]+)\/timeline$/);
    if(req.method==='GET' && timeline && uuid.test(timeline[1])) {
      const events=channel.timeline(key,timeline[1]);
      send(res,events?200:404,events?{events}:{error:'找不到任务'});
      return;
    }
    const approvalMatch=path.match(/^\/api\/tasks\/([\w-]+)\/approval$/);
    if(req.method==='POST' && approvalMatch && uuid.test(approvalMatch[1])) {
      try {
        const task=channel.approval(key,approvalMatch[1],await payload(req));
        send(res,task?200:404,task?{task:toWebTask(task)}:{error:'找不到待审批任务'});
      }catch(error){
        if(!res.destroyed)send(res,error instanceof ApprovalStateError?409:400,{error:error instanceof ApprovalStateError?error.message:'无法处理审批'});
      }
      return;
    }
    const retryMatch=path.match(/^\/api\/tasks\/([\w-]+)\/retry$/);
    if(req.method==='POST' && retryMatch && uuid.test(retryMatch[1])) {
      try{
        const r=channel.retry(key,retryMatch[1],await payload(req));
        if(!r){send(res,404,{error:'找不到任务'});return;}
        send(res,r.duplicate?200:201,{task:toWebTask(r.task),duplicate:r.duplicate});
      }catch(error){
        if(res.destroyed)return;
        if(error instanceof EventConflictError || error instanceof RetryStateError)send(res,409,{error:error.message});
        else if(error instanceof QueueFullError)send(res,429,{error:error.message});
        else send(res,400,{error:'无法重试任务'});
      }
      return;
    }
    const match=path.match(/^\/api\/tasks\/([\w-]+)\/cancel$/);
    if(req.method==='POST' && match && uuid.test(match[1])) {
      const task=channel.cancel(key,match[1]);
      send(res,task?200:404,task?{task:toWebTask(task)}:{error:'找不到任务'});return;
    }
    send(res,404,{error:'找不到页面'});
  });
}
function session(req:IncomingMessage) {
  const val=(req.headers.cookie ?? '').split(';').map(x=>x.trim()).find(x=>x.startsWith('rundo_demo='))?.slice(11);
  return val && uuid.test(val) ? val : undefined;
}
export async function serve() {
  process.umask(0o077);
  const dir=resolve(process.env.RUNDO_DATA_DIR || '.rundo-web');
  await mkdir(dir,{recursive:true,mode:0o700});
  const store=new Store(join(dir,'rundo.sqlite'));
  const server=webServer(store);
  server.on('close',()=>store.close());
  const port=Number(process.env.PORT || 8787);
  server.listen(port,'127.0.0.1',()=>console.log(`Rundo browser demo at http://127.0.0.1:${port}`));
  const stop=()=>server.close();
  process.once('SIGINT',stop);process.once('SIGTERM',stop);
}
if(process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) await serve();
