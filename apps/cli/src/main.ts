import { randomUUID } from 'node:crypto';
const [command,value,...extra]=process.argv.slice(2);
const port=Number(process.env.PORT||8787);
if(!Number.isInteger(port)||port<1||port>65535)throw new Error('无效端口');
const origin='http://127.0.0.1:'+port;
if(command==='doctor'){
  const response=await fetch(origin+'/health',{signal:AbortSignal.timeout(5000)});
  if(!response.ok)process.exitCode=1;
  console.log(await response.text());
}else if(command==='submit'||command==='status'||command==='cancel'){
  const token=process.env.RUNDO_PREVIEW_TOKEN;
  if(!token||!value)throw new Error('缺少本地预览令牌或参数');
  const submit=command==='submit';
  const path=submit?'/v1/tasks':'/v1/tasks/'+encodeURIComponent(value)+(command==='cancel'?'/cancel':'');
  const response=await fetch(origin+path,{
    method:command==='status'?'GET':'POST',
    headers:{authorization:'Bearer '+token,'content-type':'application/json'},
    body:submit?JSON.stringify({channel:'cli',installation:'preview',thread:'terminal',messageId:randomUUID(),text:[value,...extra].join(' ')}):undefined,
    signal:AbortSignal.timeout(5000)
  });
  if(!response.ok)process.exitCode=1;
  console.log(await response.text());
}else console.log('pnpm rundo -- doctor | submit <text> | status <task-id> | cancel <task-id>');
