import {fork} from 'node:child_process';
import {existsSync,watch} from 'node:fs';
import {lstat,mkdtemp,readdir,realpath,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
const argv=process.argv.slice(2);
if(argv[0]==='--')argv.shift();

async function supervise(){
  const home=await realpath(await mkdtemp(join(tmpdir(),'rundo-dev-')));
  const identity=await lstat(home,{bigint:true});
  const watchers=[];
  let child,reload=false,stopping=false,pending;
  let generation=0,change;
  function stop(){
    stopping=true;clearTimeout(pending);
    if(child?.connected)child.send({type:'stop'});
  }
  process.on('SIGINT',stop);process.on('SIGTERM',stop);
  try{
    function changed(area,_event,name){
      if(stopping||typeof name==='string'&&!/\.(?:m?[jt]sx?|css|html)$/.test(name))return;
      clearTimeout(pending);
      if(change!=='source')change=area;
      pending=setTimeout(()=>{
        if(child?.connected)child.send({type:change});
        change=undefined;
      },150);
    }
    for(const parent of ['apps','packages']){
      for(const item of await readdir(resolve(root,parent),{withFileTypes:true})){
        if(!item.isDirectory())continue;
        const area=parent==='apps'&&item.name==='web'?'web':'source';
        try{const w=watch(resolve(root,parent,item.name,'src'),{recursive:true},changed.bind(null,area));w.on('error',()=>w.close());watchers.push(w);}
        catch{/* A package without src has nothing to watch. */}
      }
    }
    do {
      reload=false;
      child=fork(fileURLToPath(new URL('./dev-process.ts',import.meta.url)),[home,...argv],
        {cwd:root,stdio:['inherit','inherit','inherit','ipc'],detached:process.platform!=='win32'});
      const observed=++generation;
      child.on('message',value=>{if(observed===generation&&value?.type==='reload')reload=true;});
      const code=await new Promise((done,fail)=>{child.once('exit',done);child.once('error',fail);});
      if(!reload||stopping){process.exitCode=code??(stopping?0:1);break;}
    }while(!stopping);
  }finally{
    stopping=true;clearTimeout(pending);
    for(const watcher of watchers)watcher.close();
    process.off('SIGINT',stop);process.off('SIGTERM',stop);
    // A replaced/symlinked directory is not the temporary tree we created.
    const current=await lstat(home,{bigint:true}).catch(()=>undefined);
    if(current?.isDirectory()&&current.dev===identity.dev&&current.ino===identity.ino)await rm(home,{recursive:true,force:true});
  }
}

try{
  if(!argv.includes('--guide')&&!argv.includes('--help')&&!existsSync(resolve(root,'apps/server/node_modules/hono'))&&
    !existsSync(resolve(root,'node_modules/hono')))throw Error('尚未安装工作区依赖。先运行 npm run dev:setup，一次完成安装与预览。');
  if(argv.includes('--login')||argv.includes('--login-status')){
    const {devLogin}=await import('./dev-options.ts');
    process.exitCode=await devLogin(argv);
  }else if(argv.includes('--doctor')||argv.includes('--help')&&argv.filter(arg=>arg!=='--local-codex').length===1){
    const {devDoctor,devHelp}=await import('./dev-options.ts');
    if(argv.includes('--doctor'))await devDoctor(argv);else console.log(devHelp);
  }else{
    if(argv.includes('--guide')){
      if(argv.length!==1)throw Error('--guide 只显示接入指引，不能与其他选项组合。');
      const {serveDiscoveryGuide}=await import('./dev-guide.ts');
      await serveDiscoveryGuide(Boolean(process.stdin.isTTY&&process.stdout.isTTY));
    }else await supervise();
  }
}catch(error){
  process.exitCode=1;
  console.error(error instanceof Error?error.message:'无法启动开发服务，请运行 pnpm dev --doctor。');
}
