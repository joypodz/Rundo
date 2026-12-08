import {expect,it,vi} from 'vitest';
import {guidedInit} from '../../apps/cli/src/commands/guided-init.ts';

it('initializes once, lists fixed recipes, and never installs on an empty or invalid selection',async()=>{
  const initialize=vi.fn(async()=>({ready:true}));
  const install=vi.fn(async()=>({status:'declined'}));
  const discover=vi.fn(async(name:string)=>({
    name:name as 'qoder'|'codex'|'claude-code',available:name==='qoder',
    authStatus:'not-checked' as const,installedByRundo:false,
    options:name==='codex'?[{packageManager:'npm' as const,available:true,argv:['install','--global','fixture-acp']}]:[],
  }));
  const choose=vi.fn(async(_lines:readonly string[])=>'');
  for(const answer of ['', '0', '2', '1;install']){
    choose.mockResolvedValueOnce(answer);
    expect(await guidedInit({initialize,install,discover,choose})).not.toHaveProperty('installation');
  }
  expect(install).not.toHaveBeenCalled();
  expect(initialize).toHaveBeenCalledTimes(4);
  expect(choose.mock.calls[0]?.[0]).toContain('1. codex：npm install --global fixture-acp');
  expect(choose.mock.calls[0]?.[0]).toContain('qoder：已找到可执行文件；登录态未检查');
  choose.mockResolvedValueOnce('1');
  expect(await guidedInit({initialize,install,discover,choose})).toMatchObject({installation:{status:'declined'}});
  expect(install).toHaveBeenCalledExactlyOnceWith('codex','npm');
});
