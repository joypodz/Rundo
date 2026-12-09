import {spawn} from 'node:child_process';
import {access,mkdir,mkdtemp,realpath,rm} from 'node:fs/promises';
import {constants} from 'node:fs';
import {tmpdir} from 'node:os';
import {isAbsolute,join} from 'node:path';
import {JsonLineRpc} from '../packages/agent-drivers/src/transport/json-line-rpc.ts';
import {inspectCodexHandshake,inspectCodexModelCatalog} from '../packages/agent-drivers/src/codex/probe.ts';

const [arg,mode,...rest]=process.argv.slice(2);
if(process.platform!=='linux'||!arg||!isAbsolute(arg)||(mode!==undefined&&mode!=='--models')||rest.length)
  throw Error('请提供 Linux 上已安装的 Codex CLI 绝对路径，可选择 --models');

const binary=await realpath(arg);
await access(binary,constants.X_OK);
await access('/usr/bin/unshare',constants.X_OK);
const dir=await mkdtemp(join(tmpdir(),'rundo-codex-offline-'));
try{
  const home=join(dir,'home'),state=join(dir,'state');
  await mkdir(home);await mkdir(state);
  // No inherited credentials, account state or network. If the namespace cannot start, do not fall back.
  const child=spawn('/usr/bin/unshare',['--user','--map-root-user','--net','--fork','--kill-child=SIGKILL','--',
    binary,'app-server','--listen','stdio://'],{
    cwd:dir,env:{HOME:home,CODEX_HOME:state,PATH:'/usr/bin:/bin',TMPDIR:dir,LANG:'C.UTF-8'},
    stdio:['pipe','pipe','ignore'],
  });
  const ended=new Promise<void>(resolve=>{
    child.once('exit',()=>resolve());child.once('error',()=>resolve());
  });
  const rpc=new JsonLineRpc(child.stdout,child.stdin,'codex-app-server');
  child.once('error',()=>rpc.close());
  try{
    const report=await inspectCodexHandshake(rpc);
    if(!report.initialized||report.executionEnabled)throw Error('离线握手状态无效');
    if(mode==='--models'){
      const catalog=await inspectCodexModelCatalog(rpc);
      // Diagnostic proof only: no model names, cursors, account fields or server messages.
      console.log(JSON.stringify({initialized:true,catalog:catalog.status,modelCount:catalog.models.length,
        modelsWithReasoning:catalog.models.filter(item=>item.reasoningEfforts.length>0).length,
        executionEnabled:false,modelCalled:false}));
    }else console.log('真实 Codex App Server 离线初始化通过；未登录、未创建线程或发送模型请求。');
  }finally{
    rpc.close();
    if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');
    await ended;
  }
}finally{await rm(dir,{recursive:true,force:true});}
