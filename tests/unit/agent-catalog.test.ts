import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {builtInPlan,builtinCatalog} from '../../apps/cli/src/commands/agent-plan.ts';
import {AgentManifest} from '../../packages/protocol/src/agent/manifest.ts';
import {builtinAgent} from '../../packages/protocol/src/agent/catalog.ts';

it('reports fixed installer plans and detects executable names without launching anything',async()=>{
  const home=await mkdtemp(join(tmpdir(),'rundo-agent-plan-'));
  try{
    const ext=process.platform==='win32'?'.exe':'';
    await writeFile(join(home,'npm'+ext),'fixture must not be executed',{mode:0o700});
    await writeFile(join(home,'codex-acp'+ext),'fixture must not be executed',{mode:0o700});
    expect(builtinCatalog().map(agent=>agent.name)).toEqual(['qoder','codex','claude-code']);
    const plan=await builtInPlan('codex',{PATH:home});
    expect(plan).toMatchObject({name:'codex',available:true,authStatus:'not-checked',installedByRundo:false});
    expect(plan.options[0]).toEqual({packageManager:'npm',available:true,
      argv:['install','--global','@agentclientprotocol/codex-acp']});
    expect(plan.options[1]).toEqual({packageManager:'pnpm',available:false,
      argv:['add','--global','@agentclientprotocol/codex-acp']});
    expect(JSON.stringify(plan)).not.toContain(home);
    await expect(builtInPlan('../codex',{PATH:home})).rejects.toThrow();
  }finally{await rm(home,{recursive:true,force:true});}
});

it('manifest recipes reject flags, shell text, duplicate recipes, and hosted installation',()=>{
  const source=builtinAgent('qoder')!.manifest;
  for(const recipe of [
    {manager:'npm',packageName:'--global'},
    {manager:'pnpm',packageName:'@fixture/pkg; other-command'},
    {manager:'sh',packageName:'qoder'},
    {manager:'npm',packageName:'@fixture/pkg',args:['install']},
  ]){
    expect(AgentManifest.safeParse({...source,installRecipes:[recipe]}).success).toBe(false);
  }
  expect(AgentManifest.safeParse({...source,installRecipes:[source.installRecipes![0],source.installRecipes![0]]}).success).toBe(false);
  expect(AgentManifest.safeParse({...source,driver:'http-sse',runtime:'cloud',entry:'https://example.com/agent'}).success).toBe(false);
  expect(builtinAgent('claude-code')!.executable).toBe('claude-agent-acp');
});

it('builtin registration never installs and only writes metadata for a detected adapter',async()=>{
  const {agentCommand}=await import('../../apps/cli/src/commands/agent.ts');
  const home=await mkdtemp(join(tmpdir(),'rundo-agent-register-'));
  const data=join(home,'data'), env={PATH:home,RUNDO_DATA_DIR:data};
  try{
    const missing=await agentCommand(['add','--builtin','qoder'],home,env);
    expect(missing).toMatchObject({registered:false,plan:{available:false,installedByRundo:false}});
    const ext=process.platform==='win32'?'.exe':'';
    await writeFile(join(home,'qoder'+ext),'must not be executed',{mode:0o700});
    expect(await agentCommand(['add','--builtin','qoder'],home,env)).toEqual({registered:'qoder',authStatus:'not-checked'});
    await expect(agentCommand(['add','--builtin','qoder'],home,env)).rejects.toThrow();
    const list=await agentCommand(['list'],home,env);
    expect(list).toMatchObject({agents:[{name:'qoder',runtime:'local'}]});
    expect(JSON.stringify(list)).not.toContain('installRecipes');
  }finally{await rm(home,{recursive:true,force:true});}
});
