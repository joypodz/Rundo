import {spawn,type ChildProcess} from 'node:child_process';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {constants} from 'node:fs';
import {access,lstat,mkdir,mkdtemp,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {isAbsolute,join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';

import {displayIpc} from './vscode-display-ipc.ts';

const usage='Usage: node scripts/vscode-host-proof.ts --editor-executable /absolute/code --isolated-runner\n       node scripts/vscode-host-proof.ts --preflight --isolated-runner [--editor-executable /absolute/code]';
const fromRepo=(path:string)=>fileURLToPath(new URL('../'+path,import.meta.url));
async function readJson<T>(response:Response):Promise<T>{
  try{return await response.json() as T;}catch{throw Error('Invalid response from the isolated Mock preview');}
}
function canonicalArg(candidate:string|undefined):candidate is string{
  return candidate!==undefined&&isAbsolute(candidate)&&!/[\x00-\x1f\x7f]/.test(candidate);
}
function settings(args:readonly string[]){
  if(args.length===1&&args[0]==='--help')return {mode:'help'} as const;
  if(args[0]==='--preflight'&&args[1]==='--isolated-runner'){
    if(args.length===2)return {mode:'preflight',editor:undefined} as const;
    if(args.length===4&&args[2]==='--editor-executable'&&canonicalArg(args[3]))
      return {mode:'preflight',editor:args[3]} as const;
  }
  if(args.length===3&&args[0]==='--editor-executable'&&args[2]==='--isolated-runner'&&canonicalArg(args[1]))
    return {mode:'run',editor:args[1]} as const;
  throw Error(usage);
}
async function canonicalExecutable(path:string){
  try{
    if(await realpath(path)!==path||!(await lstat(path)).isFile())return false;
    await access(path,constants.X_OK);
    return true;
  }catch{return false;}
}
function hasDisplayMarker(){return Boolean(process.env.DISPLAY||process.env.WAYLAND_DISPLAY);}
async function preflight(candidate?:string){
  const linux=process.platform==='linux',nonRoot=linux&&(process.getuid?.()??0)>0;
  const [ipc,accepted]=await Promise.all([displayIpc(),candidate===undefined?false:canonicalExecutable(candidate)]);
  const displayMarker=hasDisplayMarker()?'set':'missing';
  const executable=candidate===undefined?'not-supplied':accepted?'canonical-file':'unavailable';
  const readyForOperatorCheck=linux&&nonRoot&&displayMarker==='set'&&accepted&&ipc==='private-unix-available';
  console.log(JSON.stringify({linux,nonRoot,displayMarker,executable,ipc,readyForOperatorCheck,
    isolatedDisplayVerified:false,editorProvenanceVerified:false,liveEditorValidation:false}));
  if(!readyForOperatorCheck)process.exitCode=2;
}
async function loopbackPort(){
  const reserved=createServer();
  reserved.listen(0,'127.0.0.1');
  await once(reserved,'listening');
  const port=(reserved.address() as {port:number}).port;
  await new Promise<void>((resolve,reject)=>reserved.close(error=>error?reject(error):resolve()));
  return port;
}
function launch(executable:string,args:string[],cwd:string,env:NodeJS.ProcessEnv){
  const child=spawn(executable,args,{cwd,env,stdio:'ignore',shell:false});
  const stopped=new Promise<number>(resolve=>{
    child.once('error',()=>resolve(1));child.once('exit',code=>resolve(code??1));
  });
  return {child,stopped};
}
type Launched={child:ChildProcess;stopped:Promise<number>};
async function shutdown(job:Launched|undefined){
  if(!job||job.child.exitCode!==null||job.child.signalCode!==null)return;
  job.child.kill('SIGTERM');
  const timer=setTimeout(()=>job.child.kill('SIGKILL'),1800);
  try{await job.stopped;}finally{clearTimeout(timer);}
}
async function main(){
  const option=settings(process.argv.slice(2));
  if(option.mode==='help'){console.log(usage);return;}
  if(option.mode==='preflight'){await preflight(option.editor);return;}
  if(process.platform!=='linux')throw Error('Use an authorized isolated Linux test runner');
  if(!hasDisplayMarker())throw Error('The isolated runner needs its own display');
  if((process.getuid?.()??0)===0)throw Error('The isolated runner must not run the editor as root');
  const binary=option.editor;
  if(!await canonicalExecutable(binary))throw Error('Choose the canonical installed editor executable');
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-editor-proof-')));
  const fixture=join(root,'fixture.json'),evidence=join(root,'evidence.json'),data=join(root,'rundo-data');
  const home=join(root,'home'),toolTmp=join(root,'tmp'),editorData=join(root,'editor'),workspace=join(root,'workspace');
  let server:Launched|undefined,editor:Launched|undefined;
  const interrupted=Promise.withResolvers<number>(),stop=()=>interrupted.resolve(1);
  process.once('SIGINT',stop);process.once('SIGTERM',stop);
  try{
    for(const path of [home,toolTmp,editorData,workspace,join(editorData,'User'),join(root,'extensions')])await mkdir(path,{mode:0o700});
    await writeFile(join(editorData,'User','settings.json'),JSON.stringify({
      'telemetry.telemetryLevel':'off','extensions.autoUpdate':false,'extensions.autoCheckUpdates':false,
      'update.mode':'none','workbench.startupEditor':'none',
    }),{mode:0o600});
    const port=await loopbackPort(),origin='http://127.0.0.1:'+port;
    const env={PATH:'/usr/bin:/bin',HOME:home,TMPDIR:toolTmp,XDG_CONFIG_HOME:home,XDG_CACHE_HOME:home};
    server=launch(process.execPath,[fromRepo('tests/helpers/rundo-preview-cli.ts'),'up','--local'],workspace,{
      ...env,PORT:String(port),RUNDO_DATA_DIR:data,RUNDO_STORAGE_BACKEND:'sqlite',RUNDO_PREVIEW_APPROVAL:'1',
    });
    let ready=false;
    for(let i=0;i<80;i++){
      if(server.child.exitCode!==null||server.child.signalCode!==null)break;
      ready=await fetch(origin+'/health',{redirect:'error',signal:AbortSignal.timeout(250)})
        .then(async response=>response.ok&&(await response.json() as {mode?:string}).mode==='mock').catch(()=>false);
      if(ready)break;
      if(await Promise.race([delay(50,false),interrupted.promise.then(()=>true)]))throw Error('Runner interrupted');
    }
    if(!ready)throw Error('Isolated Mock preview did not start');
    const tokenFile=join(data,'local.token'),token=(await readFile(tokenFile,'utf8')).trim();
    if(!/^[a-f0-9]{64}$/.test(token))throw Error('Invalid synthetic token');
    const headers={authorization:'Bearer '+token,'content-type':'application/json'};
    const request=(path:string,body?:unknown)=>fetch(origin+path,{
      method:body===undefined?'GET':'POST',headers,redirect:'error',signal:AbortSignal.timeout(1200),
      body:body===undefined?undefined:JSON.stringify(body),
    });
    const cap=await readJson<{mode?:string;realProviders?:boolean;storage?:string}>(await request('/v1/mock/capabilities'));
    if(cap.mode!=='mock-only'||cap.realProviders!==false||cap.storage!=='sqlite')throw Error('Isolated preview is not Mock-only');
    const created=await request('/v1/tasks',{channel:'web',installation:'preview',thread:'web-console',messageId:randomUUID(),text:'Synthetic editor host proof.'});
    if(created.status!==201)throw Error('Could not register synthetic task');
    const {task}=await readJson<{task:{id:string;approval?:{state:string}}}>(created);
    if(!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(task.id)||task.approval?.state!=='pending')
      throw Error('Synthetic task failed safety gate');
    const cancelled=await request('/v1/tasks/'+task.id+'/cancel',{});
    if(!cancelled.ok)throw Error('Could not prepare synthetic terminal task');
    await writeFile(fixture,JSON.stringify({v:1,port,tokenFile,taskId:task.id,proofFile:evidence}),{flag:'wx',mode:0o600});
    const display=Object.fromEntries(['DISPLAY','WAYLAND_DISPLAY','XAUTHORITY','XDG_RUNTIME_DIR'].flatMap(k=>process.env[k]?[[k,process.env[k]]]:[]));
    editor=launch(binary,[
      '--extensionDevelopmentPath='+fromRepo('tests/helpers/vscode-preview'),
      '--extensionTestsPath='+fromRepo('tests/helpers/vscode-preview/host-test/index.cjs'),
      '--user-data-dir='+editorData,'--extensions-dir='+join(root,'extensions'),'--disable-extensions','--new-window',
    ],workspace,{...env,...display,RUNDO_EDITOR_FIXTURE:fixture});
    const timed=AbortSignal.timeout(90_000);
    const code=await Promise.race([editor.stopped,interrupted.promise,new Promise<number>(resolve=>timed.addEventListener('abort',()=>resolve(1),{once:true}))]);
    if(code!==0)throw Error('Editor host proof did not finish');
    const report=await lstat(evidence);
    if(!report.isFile()||report.size>4096)throw Error('Invalid editor host evidence file');
    let result:Record<string,unknown>;
    try{result=JSON.parse(await readFile(evidence,'utf8')) as Record<string,unknown>;}
    catch{throw Error('Invalid editor host evidence');}
    if(result.v!==1||result.activated!==true||result.commands!==true||result.loopbackTree!==true||result.loopbackFollow!==true||
      result.forgetCommandInvoked!==true||result.secretStorageImportVerified!==false||result.visualUiVerified!==false||
      typeof result.editorVersion!=='string'||!/^\d+\.\d+\.\d+(?:-insider)?$/.test(result.editorVersion))
      throw Error('Invalid editor host proof');
    console.log(JSON.stringify({v:1,editorVersion:result.editorVersion,activated:true,commands:true,
      loopbackTree:true,loopbackFollow:true,forgetCommandInvoked:true,secretStorageImportVerified:false,visualUiVerified:false}));
  }finally{
    process.removeListener('SIGINT',stop);process.removeListener('SIGTERM',stop);
    await shutdown(editor);await shutdown(server);await rm(root,{recursive:true,force:true});
  }
}
try{await main();}catch(error){
  console.error(error instanceof Error&&!('path' in error)?error.message:'Isolated editor proof failed');
  process.exitCode=1;
}
