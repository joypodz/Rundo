import {randomBytes,randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {chmod,lstat,mkdtemp,realpath,rm,writeFile} from 'node:fs/promises';
import {createConnection} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {listenUnixDaemonHealth} from '../../apps/cli/src/daemon/unix-ipc.ts';

async function request(path:string,input:object){
  return new Promise<unknown>((resolve,reject)=>{
    const socket=createConnection(path,()=>socket.write(JSON.stringify(input)+'\n'));
    socket.setEncoding('utf8');
    socket.setTimeout(1500,()=>socket.destroy(Error('fixture timeout')));
    let text='';socket.on('data',part=>text+=part);socket.on('error',reject);
    socket.on('end',()=>{try{resolve(JSON.parse(text));}catch(error){reject(error);}});
  });
}

it.skipIf(process.platform==='win32'||process.env.RUNDO_VERIFY_UNIX_SOCKET!=='1')('uses a protected Unix socket, refuses a second bind, and authenticates before responding',async()=>{
  const directory=await realpath(await mkdtemp(join(tmpdir(),'rundo-uds-'))),token=randomBytes(32).toString('hex');
  let daemon:Awaited<ReturnType<typeof listenUnixDaemonHealth>>|undefined;
  try{
    await chmod(directory,0o755);
    await expect(listenUnixDaemonHealth({directory,token})).rejects.toThrow();
    await chmod(directory,0o700);
    await writeFile(join(directory,'local.token'),token+'\n',{flag:'wx',mode:0o600});
    const id=randomUUID();
    daemon=await listenUnixDaemonHealth({directory,token,async taskStatus(actual,operation){
      if(actual===id&&operation==='status')return {id,state:'running',cancellationRequested:false};
    }});
    const endpoint=join(directory,'daemon.sock');
    expect(daemon.path).toBe(endpoint);
    expect((await lstat(endpoint)).mode&0o777).toBe(0o600);
    await expect(listenUnixDaemonHealth({directory,token})).rejects.toThrow();
    await expect(request(endpoint,{op:'ping',token:'f'.repeat(64)})).resolves.toEqual({ok:false});
    await expect(request(endpoint,{op:'run',token})).resolves.toEqual({ok:false});
    await expect(request(endpoint,{op:'ping',token})).resolves.toEqual({ok:true,transport:'unix'});
    const {daemonTaskStatus}=createRequire(import.meta.url)('../../apps/vscode-extension/src/daemon-status.cjs');
    await expect(daemonTaskStatus(id,{RUNDO_HOME:directory})).resolves.toEqual({state:'running',cancellationRequested:false});
    await daemon.close();
    await expect(lstat(endpoint)).rejects.toThrow();
  }finally{await daemon?.close();await rm(directory,{recursive:true,force:true});}
});
