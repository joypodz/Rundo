import {fork} from 'node:child_process';
import {watch} from 'node:fs';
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
  let generation=0;
  function stop(){
    stopping=true;clearTimeout(pending);
    if(child?.connected)child.send({type:'stop'});
  }
  process.on('SIGINT',stop);process.on('SIGTERM',stop);
  try{
    function changed(_event,name){
      if(stopping||typeof name==='string'&&!/\.(?:m?[jt]sx?|css|html)$/.test(name))return;
      clearTimeout(pending);
      pending=setTimeout(()=>{if(child?.connected)child.send({type:'source'});},150);
    }
    for(const parent of ['apps','packages']){
      for(const item of await readdir(resolve(root,parent),{withFileTypes:true})){
        if(!item.isDirectory())continue;
        try{const w=watch(resolve(root,parent,item.name,'src'),{recursive:true},changed);w.on('error',()=>w.close());watchers.push(w);}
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
  if(argv.length===1&&(argv[0]==='--login'||argv[0]==='--login-status')){
    const {loginBundledCodex}=await import('../apps/cli/src/commands/codex-login.ts');
    process.exitCode=await loginBundledCodex(argv[0]==='--login-status');
  }else if(argv.includes('--doctor')||argv.length===1&&argv[0]==='--help'){
    const {devDoctor,devHelp}=await import('./dev-options.ts');
    if(argv.includes('--doctor'))await devDoctor(argv);else console.log(devHelp);
  }else{
    const tty=Boolean(process.stdin.isTTY&&process.stdout.isTTY);
    if(argv.includes('--guide')||(tty&&!argv.length)){
      const {discoveryGuideReason,serveDiscoveryGuide}=await import('./dev-guide.ts');
      const reason=await discoveryGuideReason(argv,tty);
      if(reason)await serveDiscoveryGuide(tty,reason);else await supervise();
    }else await supervise();
  }
}catch(error){
  process.exitCode=1;
  console.error(error instanceof Error?error.message:'无法启动开发服务，请运行 pnpm dev --doctor。');
}
