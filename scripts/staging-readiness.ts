import {execFile} from 'node:child_process';
import {constants} from 'node:fs';
import {access,lstat,mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {evaluateStaging,parseStagingArgs,usage,type IsolationProbe,type DisplayIpcProbe} from './staging-contract.ts';
import {doctorOffline} from '../apps/cli/src/commands/doctor.ts';

const run=promisify(execFile);
async function linuxIsolation():Promise<IsolationProbe>{
  if(process.platform!=='linux')return 'not-linux';
  const executable='/usr/bin/bwrap';
  try{await access(executable,constants.X_OK);}catch{return 'not-installed';}
  const home=await mkdtemp(join(tmpdir(),'rundo-staging-'));
  try{
    // Only start a fixed no-op with system binaries. Do not mount project files,
    // inherit credentials, share the network namespace or fall back without isolation.
    await run(executable,['--unshare-all','--die-with-parent','--new-session','--clearenv',
      '--ro-bind','/usr','/usr','--symlink','usr/bin','/bin','--symlink','usr/lib','/lib',
      '--symlink','usr/lib64','/lib64','--tmpfs','/tmp','--chdir','/tmp','--','/bin/true'],
      {cwd:home,env:{PATH:'/usr/bin:/bin',HOME:home,TMPDIR:home},timeout:2500,maxBuffer:4096});
    return 'no-op-passed';
  }catch{return 'blocked';}
  finally{await rm(home,{recursive:true,force:true});}
}
async function displayIpc():Promise<DisplayIpcProbe>{
  if(process.platform!=='linux')return 'not-linux';
  const directory=await mkdtemp(join(tmpdir(),'rundo-display-'));
  try{
    // Independent primitive only: no access to actual DISPLAY, window server, or user data.
    return await new Promise<DisplayIpcProbe>(resolve=>{
      const probe=createServer();
      probe.once('error',()=>resolve('private-unix-blocked'));
      probe.listen(join(directory,'probe.sock'),()=>probe.close(error=>
        resolve(error?'private-unix-blocked':'private-unix-available')));
    });
  }catch{return 'private-unix-blocked';}
  finally{await rm(directory,{recursive:true,force:true});}
}
async function desktopPresent(candidate?:string){
  if(candidate){
    try{
      // Runner-provided candidates may be outside system install paths, but are never run here.
      // Avoid following an explicit symlink to a different target.
      if(!(await lstat(candidate)).isFile())return false;
      await access(candidate,constants.X_OK);
      return true;
    }catch{return false;}
  }
  // Probe only fixed shortcuts; do not start VS Code or read any application profile.
  const choices=process.platform==='darwin'?['/Applications/Visual Studio Code.app/Contents/MacOS/Electron']:
    ['/usr/bin/code','/usr/local/bin/code','/snap/bin/code'];
  for(const path of choices)try{await access(path,constants.X_OK);return true;}catch{/* not at this path */}
  return false;
}
async function main(){
  const selection=parseStagingArgs(process.argv.slice(2));
  if(selection.help){console.log(usage);return;}
  const [agentProbe,isolatedNoOp,desktop,ipc]=await Promise.all([
    // Isolate the command discovery from Rundo credentials and custom Node configuration.
    doctorOffline({PATH:process.env.PATH,RUNDO_PREVIEW_TOKEN:''}),linuxIsolation(),desktopPresent(selection.editorExecutable),
    selection.required.includes('editor-display-ipc')?displayIpc():undefined,
  ]);
  const evidence={linuxIsolation:isolatedNoOp,
    editor:{desktopDetected:desktop,displayDetected:Boolean(process.env.DISPLAY||process.env.WAYLAND_DISPLAY),
      probeSource:selection.editorExecutable?'explicit-candidate':'system-paths',...(ipc?{ipc}:{})},
    agentCommands:agentProbe.detected,
  };
  const result=evaluateStaging(evidence,selection.required);
  console.log(JSON.stringify({
    platform:process.platform,...evidence,...result,
    liveProviderCalls:false,liveEditorValidation:false,
  }));
  if(!result.requiredPrerequisitesMet)process.exitCode=2;
}
try{await main();}catch(error){
  console.error(error instanceof Error?error.message:'Staging probe failed');
  process.exitCode=1;
}
