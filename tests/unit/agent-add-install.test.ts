import {mkdtemp,mkdir,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {expect,it,vi} from 'vitest';
import {agentCommand} from '../../apps/cli/src/commands/agent.ts';

it.skipIf(process.platform==='win32')('registers the built-in manifest only after consent and re-detection',async()=>{
  const root=await mkdtemp(join(tmpdir(),'rundo-add-install-'));
  const bin=join(root,'bin'),home=join(root,'private');
  const env={PATH:bin,RUNDO_DATA_DIR:home};
  await mkdir(bin,{mode:0o700});
  const add=['add','--builtin','codex','--install','npm'];
  try{
    const decline=vi.fn(async()=>({status:'declined' as const,name:'codex'}));
    expect(await agentCommand(add,root,env,decline)).toMatchObject({registered:false,installation:{status:'declined'}});
    expect(await agentCommand(['list'],root,env)).toEqual({agents:[]});
    const finish=vi.fn(async()=>({status:'installer-finished' as const,name:'codex',available:true,authStatus:'not-checked' as const}));
    expect(await agentCommand(add,root,env,finish)).toMatchObject({registered:false,plan:{available:false}});
    expect(await agentCommand(['list'],root,env)).toEqual({agents:[]});
    finish.mockImplementationOnce(async()=>{
      await writeFile(join(bin,'codex-acp'),'fixture; never launched',{mode:0o700});
      return {status:'installer-finished',name:'codex',available:true,authStatus:'not-checked'};
    });
    expect(await agentCommand(add,root,env,finish)).toEqual({registered:'codex',authStatus:'not-checked'});
    expect(await agentCommand(['list'],root,env)).toMatchObject({agents:[{name:'codex'}]});
  }finally{await rm(root,{recursive:true,force:true});}
});
