import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {mkdir,mkdtemp,realpath,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {createRuntimeApp} from '../../apps/server/src/runtime/app.ts';
import {runtimeArtifactReader} from '../../apps/server/src/runtime/artifact-reader.ts';

it.skipIf(process.platform==='win32')('imports only explicitly selected immutable text under the enrolled workspace',async()=>{
  const parent=await realpath(await mkdtemp(join(tmpdir(),'rundo-runtime-artifact-'))),root=join(parent,'workspace');
  await mkdir(root);
  const external=join(parent,'outside.md');
  await writeFile(external,'outside');
  await symlink(external,join(root,'linked.md'));
  const text='🧪 <script>synthetic and inert</script>';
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
    const notes=uri+'/'+imported.item.id+'/notes';
    const note={id:randomUUID(),sha256:imported.item.sha256,start:0,end:2,comment:'确认结果 📝'};
    expect((await request(notes,undefined,'fixture')).status).toBe(401);
    expect((await request(notes,{...note,sha256:'0'.repeat(64)})).status).toBe(409);
    expect((await request(notes,{...note,end:1})).status).toBe(409);
    expect((await request(base+'/'+other+'/artifacts/'+imported.item.id+'/notes',note)).status).toBe(404);
    expect(await (await request(notes)).json()).toEqual({items:[]});
    const saved=await request(notes,note);
    expect(saved.status).toBe(201);
    expect(await saved.json()).toEqual({item:{...note,quote:'🧪'},duplicate:false});
    expect(await (await request(notes,note)).json()).toEqual({item:{...note,quote:'🧪'},duplicate:true});
    expect((await request(notes,{...note,comment:'Different'})).status).toBe(409);
    expect(await (await request(notes)).json()).toEqual({items:[{...note,quote:'🧪'}]});
    const latest=await (await request(uri,{relativePath:'report.md'})).json() as {item:{id:string}};
    expect(await (await request(uri+'/'+latest.item.id+'/notes')).json()).toEqual({items:[]});
    await writeFile(join(root,'base.ts'),'old\nkeep\nbefore\n');
    await writeFile(join(root,'patch.diff'),'--- a/base.ts\n+++ b/base.ts\n@@ -1 +1 @@\n-old\n+new\n@@ -3 +3 @@\n-before\n+after\n');
    const importId=async(relativePath:string)=>((await (await request(uri,{relativePath})).json()) as {item:{id:string}}).item.id;
    const baseId=await importId('base.ts'),patchId=await importId('patch.diff');
    const diff=uri+'/'+patchId+'/diff',approvals=base+'/'+task+'/accepted-diffs';
    const {patch}=await (await request(diff)).json() as {patch:{hunks:{id:string}[]}};
    const pick={baseId,hunks:[patch.hunks[1]!.id]};
    const {item:review}=await (await request(diff+'/review',pick)).json() as {item:{digest:string;text:string}};
    expect(review.text).toBe('old\nkeep\nafter\n');
    expect(await (await request(approvals)).json()).toEqual({items:[]});
    expect((await request(diff+'/accept',{...pick,digest:review.digest,hunks:[patch.hunks[0]!.id]})).status).toBe(409);
    expect((await request(diff+'/accept',{...pick,digest:review.digest})).status).toBe(201);
    expect((await request(diff+'/accept',{...pick,digest:review.digest})).status).toBe(200);
    expect((await request(approvals+'/'+review.digest)).status).toBe(200);
    expect((await request(base+'/'+other+'/accepted-diffs/'+review.digest)).status).toBe(404);
    expect(await (await request(approvals)).json()).toEqual({items:[{
      digest:review.digest,baseId,patchId,resultSha256:expect.stringMatching(/^[a-f0-9]{64}$/),
    }]});
    expect((await (await request(base+'/'+task+'/overview')).json()).task).not.toHaveProperty('files');
    expect((await request(base+'/'+task+'/cancel',{})).status).toBe(200);
    const overview=await (await request(base+'/'+task+'/overview')).json();
    expect(overview.task).toMatchObject({state:'cancelled',acceptedDiffs:1,files:expect.arrayContaining([
      expect.objectContaining({name:'base.ts',accepted:1}),expect.objectContaining({name:'patch.diff'}),
    ])});
    expect(JSON.stringify(overview)).not.toMatch(/synthetic and inert|sha256|actionDigest|digest|patchId|baseId|script|fixture/);
    enabled=false;
    expect((await request(uri,{relativePath:'report.md'})).status).toBe(409);
  }finally{await runtime.close();db.close();await rm(parent,{recursive:true,force:true});}
});
