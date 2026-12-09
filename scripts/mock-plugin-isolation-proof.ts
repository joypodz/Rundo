import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {access,mkdir,mkdtemp,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {constants} from 'node:fs';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {JsonLineRpc} from '../packages/agent-drivers/src/transport/json-line-rpc.ts';

if(process.platform!=='linux')throw Error('此固定夹具仅验收支持用户与网络命名空间的 Linux');
const unshare='/usr/bin/unshare';
await access(unshare,constants.X_OK);
const node=await realpath(process.execPath);
const fixture=await realpath(fileURLToPath(new URL('../tests/helpers/contract/guarded-node-plugin.cjs',import.meta.url)));
const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-isolation-proof-')));
let connections=0;
const server=createServer(socket=>{connections++;socket.end();});
try{
  const readable=join(root,'allowed.txt'),privateFile=join(root,'denied.txt'),home=join(root,'home');
  await mkdir(home,{mode:0o700});
  await writeFile(readable,'known synthetic data',{mode:0o600});
  await writeFile(privateFile,'second synthetic file',{mode:0o600});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const port=(server.address() as {port:number}).port;
  process.env.PROOF_PARENT_ONLY='synthetic parent marker';
  // This proof uses only a bundled fixture. If the OS barrier cannot start,
  // the proof fails instead of retrying in the parent's namespace.
  const child=spawn(unshare,['--user','--map-root-user','--net','--fork','--kill-child=SIGKILL','--',
    node,'--permission','--allow-fs-read='+fixture,'--allow-fs-read='+readable,fixture],
    {cwd:root,env:{HOME:home,TMPDIR:root,PATH:'/usr/bin:/bin',LANG:'C.UTF-8'},stdio:['pipe','pipe','ignore']});
  const exited=new Promise<[number|null,NodeJS.Signals|null]>(resolve=>{
    child.once('exit',(code,signal)=>resolve([code,signal]));child.once('error',()=>resolve([null,null]));
  });
  const rpc=new JsonLineRpc(child.stdout,child.stdin);
  child.once('error',()=>rpc.close());
  try{
    const result=await rpc.invoke('fixture/check',{readable,privateFile,port});
    assert.deepEqual(result,{readGranted:true,readDenied:true,writeDenied:true,childDenied:true,networkDenied:true,cleanEnvironment:true});
    assert.equal(await readFile(readable,'utf8'),'known synthetic data');
    assert.equal(connections,0);
    await assert.rejects(rpc.invoke('fixture/crash',{}),/已关闭/);
    assert.deepEqual(await exited,[71,null]);
    console.log('合成 Node 子进程通过只读夹具、独立网络命名空间、干净环境和崩溃隔离；不是不可信插件沙箱。');
  }finally{
    rpc.close();
    if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');
    await exited;
  }
}finally{
  if(server.listening)await new Promise<void>(resolve=>server.close(()=>resolve()));
  await rm(root,{recursive:true,force:true});
}
