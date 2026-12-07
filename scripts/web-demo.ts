import {spawn,type ChildProcess} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';

const usage='用法：pnpm demo:web（仅本机 Mock，退出后清理临时数据）';
async function main(){
  if(process.argv.length===3&&process.argv[2]==='--help'){console.log(usage);return;}
  if(process.argv.length!==2)throw Error(usage);
  const root=await mkdtemp(join(tmpdir(),'rundo-web-demo-')),data=join(root,'data');
  let child:ChildProcess|undefined,ended:Promise<number|null>|undefined,stopping=false;
  const interrupted=Promise.withResolvers<void>();
  const stop=()=>{stopping=true;interrupted.resolve();};
  process.once('SIGINT',stop);process.once('SIGTERM',stop);
  try{
    const reservation=createServer().listen(0,'127.0.0.1');
    await once(reservation,'listening');
    const port=(reservation.address() as {port:number}).port;
    await new Promise<void>((resolve,reject)=>reservation.close(error=>error?reject(error):resolve()));
    if(stopping)return;
    const origin='http://127.0.0.1:'+port,entry=fileURLToPath(new URL('./rundo.ts',import.meta.url));
    // Do not inherit database URLs, API keys, Node hooks, preview tokens or user workspaces.
    child=spawn(process.execPath,[entry,'up','--local'],{cwd:root,stdio:'ignore',env:{
      PATH:'/usr/bin:/bin',HOME:root,TMPDIR:root,PORT:String(port),RUNDO_DATA_DIR:data,RUNDO_STORAGE_BACKEND:'sqlite',
      RUNDO_PREVIEW_APPROVAL:'1',RUNDO_MOCK_DEVICE_WS:'1',RUNDO_MOCK_REQUIRE_PAIRING:'1',
      RUNDO_MOCK_SCHEDULES:'1',RUNDO_MOCK_HOSTED:'1',RUNDO_MOCK_HOSTED_CREDENTIALS:'1',
    }});
    ended=new Promise(resolve=>{child!.once('exit',code=>resolve(code));child!.once('error',()=>resolve(1));});
    let ready=false;
    for(let i=0;i<80&&!stopping;i++){
      if(child.exitCode!==null||child.signalCode!==null)break;
      ready=await fetch(origin+'/health',{signal:AbortSignal.timeout(250),redirect:'error'}).then(async response=>{
        const result=await response.json() as {ok?:boolean;mode?:string};
        return response.ok&&result.ok===true&&result.mode==='mock';
      }).catch(()=>false);
      if(ready)break;
      await delay(60);
    }
    if(stopping)return;
    if(!ready)throw Error('本机 Mock 演练未启动。现有 Rundo 数据未被使用。');
    console.log('Web 演练：'+origin+'/web');
    console.log('本次预览令牌文件：'+join(data,'local.token'));
    console.log('仅本机 Mock；Ctrl+C 退出并清理本次临时数据。');
    const code=await Promise.race([ended,interrupted.promise]);
    if(!stopping&&code!==0)throw Error('本机 Mock 演练异常结束。');
  }finally{
    process.removeListener('SIGINT',stop);process.removeListener('SIGTERM',stop);
    if(child&&ended&&child.exitCode===null&&child.signalCode===null){
      child.kill('SIGTERM');
      const force=setTimeout(()=>child?.kill('SIGKILL'),2300);
      try{await ended;}finally{clearTimeout(force);}
    }
    await rm(root,{recursive:true,force:true});
  }
}
try{await main();}
catch(error){console.error(error instanceof Error?error.message:'本机演练失败');process.exitCode=1;}
