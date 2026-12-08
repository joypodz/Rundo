import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {mkdir,mkdtemp,realpath,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {createRuntimeApp} from '../../apps/server/src/runtime-app.ts';
import {runtimeArtifactReader} from '../../apps/server/src/runtime-artifact-reader.ts';

it.skipIf(process.platform==='win32')('imports only explicitly selected immutable text under the enrolled workspace',async()=>{
  const parent=await realpath(await mkdtemp(join(tmpdir(),'rundo-runtime-artifact-'))),root=join(parent,'workspace');
  await mkdir(root);
  const external=join(parent,'outside.md');
  await writeFile(external,'outside');
  await symlink(external,join(root,'linked.md'));
  const text='<script>synthetic and inert</script>';
  await writeFile(join(root,'report.md'),text);
  await writeFile(join(root,'binary.md'),'unsafe\u0000');
  const db=new DatabaseSync(':memory:'),token='ab'.repeat(32),owner={tenant:'fixture',actor:'owner'};
  let enabled=true;
  const runtime=createRuntimeApp({db,owner,ownerToken:token,driverId:'local-acp',hooks:{async bind(){return undefined;},onText(){}},
    readArtifact:runtimeArtifactReader(root,()=>enabled)});
  const base='/v1/runtime/tasks';
  const request=(path:string,body?:object,authorization='Bearer rundo-owner-'+token)=>runtime.app.request(path,{
    method:body?'POST':'GET',headers:{authorization,'content-type':'application/json'},body:body?JSON.stringify(body):undefined,
  });
  try{
    const create=async()=>((await (await request(base,{messageId:randomUUID(),text:'fixture'})).json()) as {task:{id:string}}).task.id;
    const task=await create(),other=await create(),uri=base+'/'+task+'/artifacts';
    expect((await request(uri,{relativePath:'report.md'},'fixture')).status).toBe(401);
    for(const relativePath of ['../outside.md','linked.md','binary.md','.git/config.json']) {
      expect((await request(uri,{relativePath})).status).toBe(409);
    }
    const imported=await (await request(uri,{relativePath:'report.md'})).json() as {item:{id:string;sha256:string;name:string;bytes:number}};
    expect(imported.item).toMatchObject({name:'report.md',sha256:expect.stringMatching(/^[a-f0-9]{64}$/)});
    expect(JSON.stringify(imported)).not.toContain(text);
    expect(await (await request(uri,{relativePath:'report.md'})).json()).toEqual(imported);
    await writeFile(join(root,'report.md'),'edited later');
    expect((await request(base+'/'+other+'/artifacts/'+imported.item.id)).status).toBe(404);
    expect(await (await request(uri+'/'+imported.item.id)).json()).toEqual({item:{...imported.item,text}});
    enabled=false;
    expect((await request(uri,{relativePath:'report.md'})).status).toBe(409);
  }finally{await runtime.close();db.close();await rm(parent,{recursive:true,force:true});}
});
