import {execFile} from 'node:child_process';
import {constants} from 'node:fs';
import {access,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {doctorOffline} from '../apps/cli/src/commands/doctor.ts';

const run=promisify(execFile);
async function linuxIsolation(){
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
async function desktopPresent(){
  // Probe only fixed shortcuts; do not start VS Code or read any application profile.
  const choices=process.platform==='darwin'?['/Applications/Visual Studio Code.app/Contents/MacOS/Electron']:
    ['/usr/bin/code','/usr/local/bin/code','/snap/bin/code'];
  for(const path of choices)try{await access(path,constants.X_OK);return true;}catch{/* not at this path */}
  return false;
}
const [agentProbe,isolatedNoOp,desktop]=await Promise.all([
  // Isolate the command discovery from Rundo credentials and custom Node configuration.
  doctorOffline({PATH:process.env.PATH,RUNDO_PREVIEW_TOKEN:''}),linuxIsolation(),desktopPresent(),
]);
console.log(JSON.stringify({
  platform:process.platform,linuxIsolation:isolatedNoOp,
  editor:{desktopDetected:desktop,displayDetected:Boolean(process.env.DISPLAY||process.env.WAYLAND_DISPLAY)},
  agentCommands:agentProbe.detected,
  liveProviderCalls:false,liveEditorValidation:false,
}));
