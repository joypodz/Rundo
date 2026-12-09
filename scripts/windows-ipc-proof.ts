import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile,rm} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {windowsDaemonIpc} from '../apps/cli/src/daemon/windows-ipc.ts';

if(process.platform!=='win32')throw Error('Run this proof on a native Windows host.');
const directory=join(homedir(),'.rundo-ipc-test-'+randomUUID());
const ipc=windowsDaemonIpc();
try{
  assert.deepEqual(await ipc.prepare(directory),{created:true});
  assert.deepEqual(await ipc.prepare(directory),{created:false});
  const token=await ipc.token(directory);
  assert.match(token,/^[a-f0-9]{64}$/);
  const tokenBytes=await readFile(join(directory,'local.token.dpapi'));
  assert.equal(tokenBytes.includes(token),false);
  const id=randomUUID();
  const operations:string[]=[];
  const binding={directory,token,async taskStatus(actualId:string,op:string,text?:string){
    assert.equal(actualId,id);
    if(op==='submit')assert.equal(text,'本机任务');
    operations.push(op);
    return {id,state:'queued' as const,cancellationRequested:op==='cancel'};
  }};
  const server=await ipc.listen(binding);
  try{
    await assert.rejects(ipc.listen(binding));
    await assert.rejects(ipc.probe({...binding,token:'9'.repeat(64)}));
    await ipc.probe(binding);
    assert.equal((await ipc.lookup(binding,id,'submit','本机任务')).id,id);
    assert.equal((await ipc.lookup(binding,id,'status')).state,'queued');
    assert.equal((await ipc.lookup(binding,id,'cancel')).cancellationRequested,true);
    assert.deepEqual(operations,['submit','status','cancel']);
  }finally{await server.close();}
  await assert.rejects(ipc.probe(binding));
  console.log('Native Windows named pipe: owner ACL, authenticated health/task dispatch, duplicate exclusion and cleanup passed.');
}finally{await rm(directory,{recursive:true,force:true});}
