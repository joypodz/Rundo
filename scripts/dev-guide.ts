import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {defaultDevKind,DevUsage,parseDevArgs,probeDevCodex} from './dev-options.ts';

// Deliberately static: no detected paths, driver names from registration, token, executable form,
// JS, task routes, database, or filesystem reads on HTTP. Discovery results stay in the terminal.
const page=`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>接入本机 Agent · Rundo</title><style>:root{color-scheme:light dark}*{box-sizing:border-box}body{margin:0;font:16px/1.65 system-ui,sans-serif}main{max-width:48rem;margin:clamp(2rem,8vh,5rem) auto;padding:0 1.4rem}h1{line-height:1.2}h2{font-size:1.1rem;margin:2rem 0 .4rem}p{margin:.55rem 0}pre{padding:1rem;overflow:auto;border:1px solid #8888;border-radius:.55rem}code{font-family:ui-monospace,monospace}.flag{font-weight:650;color:#27648a}@media(prefers-color-scheme:dark){.flag{color:#9fd4ff}}</style></head>
<body><main><p class="flag">Rundo · 只读接入指南</p><h1>接入本机 Agent</h1>
<p>这里还不能聊天或执行任务。Rundo 没有启动 Agent、登录账号或创建任务账本。下面的命令由你在终端执行，不用填写 <code>server.json</code>。</p>
<h2>如果你平时用 codex 命令</h2><p><code>codex</code> 是执行程序；<code>codex-acp</code> 是 Rundo 与它通信的适配器。两者不能互换。
回到终端按 <kbd>q</kbd> 或 <kbd>Ctrl+C</kbd> 退出指南，然后运行：</p>
<pre><code>pnpm dev --driver=codex --codex-path "$(command -v codex)"</code></pre>
<p>这会请求使用你指定的本机 Codex。如果还没装项目依赖，先在仓库根目录运行 <code>pnpm install --frozen-lockfile</code>，再运行启动命令。启动器不会自动安装。</p>
<h2>如果不指定自己的 Codex</h2><pre><code>pnpm dev --driver=codex</code></pre>
<p>官方适配器默认使用它自带的 Codex。适配器已装在其他位置，可加 <code>--adapter /绝对路径/入口.js</code>。仅想检查配置时，加 <code>--doctor</code>；它不启动 Agent。</p>
<h2>如何知道真的接通了？</h2><p>准备就绪后，用新的终端链接打开聊天页。提交「只回复 OK」，核对并批准这一次任务，收到该任务的实际回复才算通过。看到本页、找到程序或握手成功都不能代替这一步。</p>
</main></body></html>`;

export async function discoveryGuideReason(args:string[],tty:boolean,env=process.env,home?:string){
  const forced=args.includes('--guide');
  if(forced&&args.length!==1)throw new DevUsage('--guide 只显示接入指引，不能与其他选项组合。');
  if(!forced&&(!tty||args.length))return;
  const {kind}=parseDevArgs([],env);
  // Never turn a configured or explicitly selected runtime's failure into a successful guide.
  if(kind||await defaultDevKind(undefined,env,home)==='registered'){
    if(forced)throw new DevUsage('已有登记或已显式选择运行端。请用 pnpm dev --doctor 核对后运行 pnpm dev。');
    return;
  }
  const found=await probeDevCodex(undefined,undefined,env,home);
  if(found.files){
    if(forced)throw new DevUsage('已找到 Codex ACP 入口。请运行 pnpm dev，或用 pnpm dev --doctor 核对。');
    return;
  }
  return found.reason;
}

export async function serveDiscoveryGuide(tty:boolean,reason:string){
  let host='';
  const server=createServer({maxHeaderSize:8192,headersTimeout:5000,requestTimeout:5000},(req,res)=>{
    res.setHeader('cache-control','no-store');
    res.setHeader('referrer-policy','no-referrer');
    res.setHeader('x-content-type-options','nosniff');
    res.setHeader('x-frame-options','DENY');
    res.setHeader('content-security-policy',"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    const fail=(code:number)=>{res.writeHead(code,{'content-type':'text/plain; charset=utf-8'});res.end();};
    if(!host||req.socket.remoteAddress!=='127.0.0.1'||req.headers.host!==host||
      (req.headers.origin!==undefined&&req.headers.origin!=='http://'+host))return fail(403);
    if(req.url!=='/setup'&&req.url!=='/')return fail(404);
    if(req.method!=='GET'&&req.method!=='HEAD'){res.setHeader('allow','GET, HEAD');return fail(405);}
    res.writeHead(200,{'content-type':'text/html; charset=utf-8'});
    res.end(req.method==='HEAD'?undefined:page);
  });
  const stopped=Promise.withResolvers<void>();
  const stop=()=>stopped.resolve();
  const key=(data:Buffer)=>{
    const k=data.toString();
    if(k==='q'||k==='\u0003')stop();
    if(k==='o'&&host){
      const url='http://'+host+'/setup';
      const opener=spawn(process.platform==='darwin'?'/usr/bin/open':'/usr/bin/xdg-open',[url],{shell:false,stdio:'ignore'});
      opener.on('error',()=>console.error('未能打开浏览器，请复制终端的接入指南链接。'));
    }
  };
  process.once('SIGINT',stop);process.once('SIGTERM',stop);
  const wasRaw=process.stdin.isRaw;
  try{
    await new Promise<void>((resolve,reject)=>{
      server.once('error',reject);
      server.listen(0,'127.0.0.1',()=>{server.off('error',reject);resolve();});
    });
    const address=server.address();if(!address||typeof address==='string')throw Error('无法启动本机接入指南。');
    host='127.0.0.1:'+address.port;
    const guide='http://'+host+'/setup';
    if(tty){
      console.log(reason+'\n本机只读接入指南（还不能执行任务）：\n'+guide+'\no 打开浏览器 · q 或 Ctrl+C 退出。准备好后重新运行 pnpm dev。');
      process.stdin.setRawMode(true);process.stdin.on('data',key);process.stdin.resume();
    }else console.log(JSON.stringify({ready:false,mode:'guide',guide}));
    await stopped.promise;
  }finally{
    if(tty){process.stdin.off('data',key);process.stdin.setRawMode(!!wasRaw);process.stdin.pause();}
    process.off('SIGINT',stop);process.off('SIGTERM',stop);
    if(server.listening){const done=new Promise<void>(resolve=>server.close(()=>resolve()));server.closeAllConnections();await done;}
  }
}
