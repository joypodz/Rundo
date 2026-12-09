import {Hono} from '../dependencies.ts';

export const previewHtml=`<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Rundo · 本地会话</title><link rel="stylesheet" href="/__test/console.css">
<main>
<h1>Rundo 本地会话</h1><p>只读 Mock 预览。检查任务状态与审批轨迹，不显示任务正文或执行日志。</p>
<form id="viewer" autocomplete="off">
<label for="task">任务 ID</label><input id="task" required maxlength="36" spellcheck="false">
<label for="token">本地预览令牌</label><input id="token" type="password" required maxlength="256" autocomplete="off">
<label><input id="follow" type="checkbox">跟随轨迹约 30 秒</label>
<button type="submit">读取任务</button><button id="stop" type="button" disabled>停止跟随</button></form>
<p id="result" aria-live="polite"></p><pre id="output" aria-label="任务状态和轨迹"></pre>
</main><script src="/__test/console.js" defer></script></html>`;

export const previewCss=`
:root{color-scheme:light dark;font:16px system-ui,sans-serif}
main{max-width:42rem;margin:3rem auto;padding:0 1.25rem}
form{display:grid;gap:.4rem}input,button{font:inherit;padding:.5rem;margin-bottom:.5rem}
button{justify-self:start}pre{white-space:pre-wrap;overflow-wrap:anywhere;padding:1rem;border:1px solid currentColor;border-radius:.4rem}
`;

export const previewScript=String.raw`
'use strict';
const form=document.getElementById('viewer');
const task=document.getElementById('task');
const secret=document.getElementById('token');
const follow=document.getElementById('follow');
const stop=document.getElementById('stop');
const result=document.getElementById('result');
const output=document.getElementById('output');
const ids=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const terminal=new Set(['succeeded','failed','cancelled']);
const states=new Set(['queued','submitting','running','cancel_requested',...terminal]);
const approvals=new Set(['pending','approved','rejected','expired','withdrawn']);
const nextState=e=>e&&Number.isSafeInteger(e.seq)&&e.seq>0&&(
  (e.kind==='approval'&&approvals.has(e.state))||
  ((e.kind==='state'||e.kind==='snapshot')&&states.has(e.state))
);
let current;
stop?.addEventListener('click',()=>{
  current?.abort();current=undefined;stop.disabled=true;result.textContent='已停止跟随。';
});
form.addEventListener('submit',async event=>{
  event.preventDefault();
  current?.abort();current=new AbortController();const run=current;
  const id=task.value.trim(),token=secret.value,watch=Boolean(follow?.checked);
  secret.value='';output.textContent='';
  if(stop)stop.disabled=true;
  if(!ids.test(id)){
    result.textContent='请输入正确的任务 ID。';return;
  }
  result.textContent='正在读取…';
  let expired=false;
  const timer=setTimeout(()=>{expired=true;run.abort();},watch?32_000:5000);
  if(watch&&stop)stop.disabled=false;
  const request=async(suffix,headers={})=>{
    const response=await fetch('/v1/tasks/'+id+'/'+suffix,{
      headers:{authorization:'Bearer '+token,...headers},cache:'no-store',redirect:'error',signal:run.signal,
    });
    if(!response.ok)throw Error('unavailable');
    return response;
  };
  try{
    const [tree,trace]=await Promise.all(['tree','trace'].map(async suffix=>(await request(suffix)).json()));
    if(run!==current)return;
    if(!Array.isArray(tree.nodes)||!tree.nodes.length||tree.nodes.length>9||
      !Array.isArray(trace.events)||trace.events.length>50)throw Error('invalid');
    const nodes=tree.nodes.map(n=>{
      if(!n||typeof n.id!=='string'||!ids.test(n.id)||!Number.isInteger(n.depth)||n.depth<0||
        n.depth>2||!states.has(n.state))throw Error('invalid');
      return {id:n.id,depth:n.depth,state:n.state,approval:approvals.has(n.approvalState)?n.approvalState:null};
    });
    const root=nodes.find(n=>n.depth===0&&n.id===id);
    if(!root)throw Error('invalid');
    let cursor=0;
    const events=trace.events.map(e=>{
      if(!nextState(e)||e.seq!==cursor+1)throw Error('invalid trace');
      cursor=e.seq;
      return {seq:e.seq,kind:e.kind,state:e.state};
    });
    const render=()=>{output.textContent=JSON.stringify({nodes,events},null,2);};
    render();
    if(!watch){result.textContent='已读取。';return;}
    result.textContent='正在跟随轨迹…';
    for(let connection=0;connection<3&&!run.signal.aborted;connection++){
      const response=await request('events?cadence=live',{'Last-Event-ID':String(cursor)});
      if(!response.headers.get('Content-Type')?.startsWith('text/event-stream')||!response.body)
        throw Error('invalid stream');
      const reader=response.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});
      let pending='';
      try{
        for(;;){
          const {done,value}=await reader.read();
          if(run!==current)return;
          if(done)break;
          pending+=decoder.decode(value,{stream:true});
          if(pending.length>24*1024)throw Error('stream bounds');
          let boundary;
          while((boundary=pending.indexOf('\n\n'))>=0){
            const lines=pending.slice(0,boundary).split('\n');
            pending=pending.slice(boundary+2);
            if(lines.length===2&&lines[0]==='event: terminal'&&lines[1].startsWith('data: ')){
              const {state}=JSON.parse(lines[1].slice(6));
              if(!terminal.has(state))throw Error('invalid terminal');
              root.state=state;render();result.textContent='任务已结束。';return;
            }
            if(lines.length!==3||lines[0]!=='id: '+(cursor+1)||lines[1]!=='event: task'||!lines[2].startsWith('data: '))
              throw Error('invalid frame');
            const e=JSON.parse(lines[2].slice(6));
            if(!nextState(e)||e.seq!==cursor+1)throw Error('invalid event');
            cursor=e.seq;
            if(e.kind==='approval')root.approval=e.state;else root.state=e.state;
            events.push({seq:e.seq,kind:e.kind,state:e.state});
            if(events.length>50)events.shift();
            render();
          }
        }
      }finally{await reader.cancel().catch(()=>{});}
    }
    if(run===current)result.textContent='跟随已结束，可重新读取。';
  }catch{
    if(run===current)result.textContent=expired&&watch?'跟随已结束，可重新读取。':
      '无法读取。请检查令牌、任务 ID 和本地预览服务。';
  }finally{
    clearTimeout(timer);
    if(run===current){current=undefined;if(stop)stop.disabled=true;}
  }
});`;

export function previewConsole(){
  const app=new Hono();
  for(const [route,type,payload] of [
    ['/__test/console','text/html; charset=utf-8',previewHtml],
    ['/__test/console.css','text/css; charset=utf-8',previewCss],
    ['/__test/console.js','text/javascript; charset=utf-8',previewScript],
  ] as const)app.get(route,c=>{
    c.header('Content-Type',type);
    c.header('Cache-Control','no-store');
    c.header('X-Content-Type-Options','nosniff');
    c.header('Referrer-Policy','no-referrer');
    c.header('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
    return c.body(payload);
  });
  return app;
}
