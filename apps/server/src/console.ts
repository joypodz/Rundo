import {Hono} from 'hono';

export const previewHtml=`<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Rundo · 本地会话</title><link rel="stylesheet" href="/console.css">
<main>
<h1>Rundo 本地会话</h1><p>只读 Mock 预览。检查任务状态与审批轨迹，不显示任务正文或执行日志。</p>
<form id="viewer" autocomplete="off">
<label for="task">任务 ID</label><input id="task" required maxlength="36" spellcheck="false">
<label for="token">本地预览令牌</label><input id="token" type="password" required maxlength="256" autocomplete="off">
<button type="submit">读取任务</button></form>
<p id="result" aria-live="polite"></p><pre id="output" aria-label="任务状态和轨迹"></pre>
</main><script src="/console.js" defer></script></html>`;

export const previewCss=`
:root{color-scheme:light dark;font:16px system-ui,sans-serif}
main{max-width:42rem;margin:3rem auto;padding:0 1.25rem}
form{display:grid;gap:.4rem}input,button{font:inherit;padding:.5rem;margin-bottom:.5rem}
button{justify-self:start}pre{white-space:pre-wrap;overflow-wrap:anywhere;padding:1rem;border:1px solid currentColor;border-radius:.4rem}
`;

export const previewScript=`
'use strict';
const form=document.getElementById('viewer');
const task=document.getElementById('task');
const secret=document.getElementById('token');
const result=document.getElementById('result');
const output=document.getElementById('output');
let current;
form.addEventListener('submit',async event=>{
  event.preventDefault();
  current?.abort();current=new AbortController();const run=current;
  const id=task.value.trim(),token=secret.value;
  secret.value='';output.textContent='';
  if(!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)){
    result.textContent='请输入正确的任务 ID。';return;
  }
  result.textContent='正在读取…';
  const timer=setTimeout(()=>run.abort(),5000);
  try{
    const get=async suffix=>{
      const response=await fetch('/v1/tasks/'+id+'/'+suffix,{
        headers:{authorization:'Bearer '+token},cache:'no-store',redirect:'error',signal:run.signal,
      });
      if(!response.ok)throw Error('unavailable');
      return response.json();
    };
    const [tree,trace]=await Promise.all([get('tree'),get('trace')]);
    if(run!==current)return;
    if(!Array.isArray(tree.nodes)||tree.nodes.length>9||!Array.isArray(trace.events)||trace.events.length>50)
      throw Error('invalid');
    output.textContent=JSON.stringify({
      nodes:tree.nodes.map(n=>({id:n.id,depth:n.depth,state:n.state,approval:n.approvalState})),
      events:trace.events.map(e=>({seq:e.seq,kind:e.kind,state:e.state})),
    },null,2);
    result.textContent='已读取。';
  }catch{
    if(run===current)result.textContent='无法读取。请检查令牌、任务 ID 和本地预览服务。';
  }finally{clearTimeout(timer);}
});`;

export function previewConsole(){
  const app=new Hono();
  for(const [route,type,payload] of [
    ['/console','text/html; charset=utf-8',previewHtml],
    ['/console.css','text/css; charset=utf-8',previewCss],
    ['/console.js','text/javascript; charset=utf-8',previewScript],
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
