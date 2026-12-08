import {mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {DisplayIpcProbe} from './staging-contract.ts';

export async function displayIpc():Promise<DisplayIpcProbe>{
  if(process.platform!=='linux')return 'not-linux';
  let directory:string|undefined;
  try{
    directory=await mkdtemp(join(tmpdir(),'rundo-display-'));
    const socket=join(directory,'probe.sock');
    // Independent primitive only: no access to actual DISPLAY, window server, or user data.
    return await new Promise<DisplayIpcProbe>(resolve=>{
      const probe=createServer();
      probe.once('error',()=>resolve('private-unix-blocked'));
      probe.listen(socket,()=>probe.close(error=>
        resolve(error?'private-unix-blocked':'private-unix-available')));
    });
  }catch{return 'private-unix-blocked';}
  finally{if(directory)await rm(directory,{recursive:true,force:true});}
}
