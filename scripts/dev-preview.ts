import {randomUUID} from 'node:crypto';
import {Worker} from 'node:worker_threads';
import {runtimeAssets} from '../apps/server/src/gateway/assets-routes.ts';

type Assets=ReturnType<typeof runtimeAssets>;

// This code is appended only in the development process. It receives revision
// numbers, never source paths, credentials, message text or task data.
function watchAssets(start:string){
  const feed=new EventSource('/assets/dev-changes');
  let [boot,code,style]=start.split('/');
  let touched=false;
  for(const name of ['input','compositionstart','pointerdown','keydown','submit'])
    document.addEventListener(name,()=>{touched=true;},{capture:true,once:true});
  feed.onmessage=event=>{
    const [generation,revision,css]=event.data.split('/');
    if(generation!==boot){
      feed.close();return;
    }
    if(revision!==code){
      feed.close();
      // Never discard a draft, dismiss an open review, or replay an interaction.
      const value=Array.from(document.querySelectorAll<HTMLInputElement|HTMLTextAreaElement>('textarea,input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"])')).some(el=>el.value);
      if(!touched&&!value&&!document.querySelector('dialog[open],[aria-modal="true"]:not([hidden])')){
        location.reload();return;
      }
      const button=document.createElement('button');
      button.type='button';button.textContent='界面已更新，保存草稿后点此刷新';
      button.addEventListener('click',()=>location.reload());
      // Keep the header anchored above the side pane and let the chat
      // scroller shrink, so both close and send remain reachable.
      const stage=document.getElementById('chat-stage');
      if(stage)stage.before(button);
      else document.body.prepend(button);
    }else if(css!==style){
      style=css;
      for(const sheet of document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')){
        const url=new URL(sheet.href);
        if(url.origin!==location.origin)continue;
        url.searchParams.set('preview',css);
        sheet.href=url.toString();
      }
    }
  };
  addEventListener('pagehide',()=>feed.close(),{once:true});
}

export function createDevPreview(modelChat:boolean){
  const boot=randomUUID(),encoder=new TextEncoder();
  let code=0,style=0,dirty=false,closed=false;
  let active:Worker|undefined;
  let current=new Map<string,string>(runtimeAssets(modelChat).map(([path,,body])=>[path,body]));
  const sessions=new Set<ReadableStreamDefaultController<Uint8Array>>();
  const version=()=>[boot,code,style].join('/');
  const event=()=>encoder.encode('data: '+version()+'\n\n');
  function publish(assets:Assets){
    let scripts=false,css=false;
    const next=new Map<string,string>();
    for(const [path,,value] of assets){
      next.set(path,value);
      if(value===current.get(path))continue;
      if(path.endsWith('.css'))css=true;else scripts=true;
    }
    if(!scripts&&!css)return;
    current=next;
    if(scripts)code++;
    if(css)style++;
    const packet=event();
    for(const sink of sessions){
      try{if((sink.desiredSize??0)>0)sink.enqueue(packet);else{sessions.delete(sink);sink.close();}}
      catch{sessions.delete(sink);}
    }
    console.log(scripts?'已更新 Web 界面。':'已更新 Web 样式。');
  }
  function refresh(){
    if(closed)return;
    if(active){dirty=true;return;}
    dirty=false;
    const worker=new Worker(new URL('./dev-web-worker.ts',import.meta.url),{
      execArgv:[],env:{},workerData:{modelChat},
    });
    active=worker;
    const timeout=setTimeout(()=>void worker.terminate(),10_000);
    worker.once('message',(assets:Assets)=>{if(!closed&&!dirty)publish(assets);});
    worker.once('error',error=>{if(!closed&&!dirty)console.error('Web 编译失败，保留上一次预览。',error.message);});
    worker.once('exit',status=>{
      clearTimeout(timeout);active=undefined;
      if(status&&!closed&&!dirty)console.error('请检查 Web 源文件，保存后自动重试。');
      if(dirty)refresh();
    });
  }
  return {
    refresh,
    body(path:string,source:string){
      const text=current.get(path)??source;
      if(!path.endsWith('.js'))return text;
      return text+'\n;('+watchAssets.toString()+')('+JSON.stringify(version())+');\n';
    },
    changes(request:Request){
      if(request.headers.get('sec-fetch-site')!=='same-origin'||
         request.headers.get('origin')&&request.headers.get('origin')!==new URL(request.url).origin)
        return new Response(null,{status:403});
      if(closed||sessions.size>=8||request.signal.aborted)return new Response(null,{status:503});
      let sink:ReadableStreamDefaultController<Uint8Array>;
      const abort=()=>{if(sessions.delete(sink))sink.close();};
      const stream=new ReadableStream<Uint8Array>({
        start(controller){
          sink=controller;sessions.add(sink);
          request.signal.addEventListener('abort',abort,{once:true});
          sink.enqueue(event());
        },
        cancel(){sessions.delete(sink);request.signal.removeEventListener('abort',abort);},
      });
      return new Response(stream,{headers:{'content-type':'text/event-stream','cache-control':'no-store'}});
    },
    close(){
      closed=true;
      for(const sink of sessions)sink.close();
      sessions.clear();
      if(active)void active.terminate();
    },
  };
}
