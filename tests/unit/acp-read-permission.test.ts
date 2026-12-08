import {mkdtemp,realpath,rename,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it,vi} from 'vitest';
import {readPermissionGate,type AcpReadPermissionRequest} from '../../packages/agent-drivers/src/node/read-permission.ts';
import {workspaceSafetyFuse} from '../../packages/agent-drivers/src/node/safety-fuse.ts';

it('offers read-only one-time permission only for an unchanged file in the current workspace',async()=>{
  const parent=await realpath(await mkdtemp(join(tmpdir(),'rundo-acp-read-')));
  const outside=join(parent,'outside.txt'),root=join(parent,'workspace');
  const {mkdir}=await import('node:fs/promises');
  await mkdir(root);
  const path=join(root,'inside.txt'),link=join(root,'alias.txt');
  try{
    await writeFile(path,'original');await writeFile(outside,'external');await symlink(outside,link);
    const scope={owner:'owner',workspace:'workspace',root};
    const guard=await workspaceSafetyFuse(scope,()=>true);
    const review=vi.fn(async()=>true);
    const gate=readPermissionGate({...scope,guard,taskId:'fixture-task',inScope:id=>id==='session',review});
    const signal=new AbortController().signal;
    const request=(id:string,where=path,kind='read'):AcpReadPermissionRequest=>({
      sessionId:'session',title:'Read fixture',
      subject:{type:'tool_call',toolCall:{toolCallId:id,kind,locations:[{path:where}],rawInput:{path:where}}},
      options:[{optionId:'forever',name:'Always',kind:'allow_always'},{optionId:'one',name:'Once',kind:'allow_once'}],
    });
    const denied={outcome:{outcome:'cancelled'}};
    expect(await gate(request('outside',outside),signal)).toEqual(denied);
    expect(await gate(request('link',link),signal)).toEqual(denied);
    expect(await gate(request('execute',path,'execute'),signal)).toEqual(denied);
    expect(await gate({...request('wrong-session'),sessionId:'other'},signal)).toEqual(denied);
    expect(review).not.toHaveBeenCalled();
    expect(await gate(request('one'),signal)).toEqual({outcome:{outcome:'selected',optionId:'one'}});
    expect(await gate(request('one'),signal)).toEqual(denied);
    expect(review).toHaveBeenCalledTimes(1);

    const replace=readPermissionGate({...scope,guard,taskId:'fixture-task',inScope:id=>id==='session',
      async review(){await rename(path,path+'.old');await writeFile(path,'replacement');return true;}});
    expect(await replace(request('replacement'),signal)).toEqual(denied);
    expect(await gate(request('aborted'),AbortSignal.abort())).toEqual(denied);
  }finally{await rm(parent,{recursive:true,force:true});}
});
