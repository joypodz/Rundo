import {expect,it,vi} from 'vitest';
import {installBuiltIn,interactiveInstall} from '../../apps/cli/src/commands/agent-install.ts';

const platform=process.platform;
const path=platform==='win32'?'C:\\fixture\\npm.exe':'/fixture/npm';
const executable={path,platform,fingerprint:'current'};
const env={PATH:''};

it('asks about the exact built-in command, and installs only on an explicit confirmation',async()=>{
  const confirm=vi.fn(async()=>false),run=vi.fn(async()=>{});
  const locate=vi.fn(async()=>executable);
  await expect(installBuiltIn('codex','npm',{locate,confirm,run},env,platform))
    .resolves.toEqual({status:'declined',name:'codex'});
  expect(run).not.toHaveBeenCalled();
  expect(confirm).toHaveBeenCalledExactlyOnceWith({agent:'codex',manager:'npm',executable:path,
    args:['install','--global','@agentclientprotocol/codex-acp']});
  confirm.mockResolvedValueOnce(true);
  const result=await installBuiltIn('codex','npm',{locate,confirm,run},env,platform);
  expect(result).toEqual({status:'installer-finished',name:'codex',available:false,authStatus:'not-checked'});
  expect(run).toHaveBeenCalledExactlyOnceWith(executable,['install','--global','@agentclientprotocol/codex-acp']);
});

it('refuses a changed executable or unknown package and cannot install from a non-TTY',async()=>{
  const locate=vi.fn(async()=>executable).mockResolvedValueOnce(executable)
    .mockResolvedValueOnce({...executable,fingerprint:'changed'});
  const confirm=vi.fn(async()=>true),run=vi.fn(async()=>{});
  await expect(installBuiltIn('qoder','npm',{locate,confirm,run},env,platform)).rejects.toThrow(/发生变化/);
  await expect(installBuiltIn('../unknown','npm',{locate,confirm,run},env,platform)).rejects.toThrow();
  expect(run).not.toHaveBeenCalled();
  if(!process.stdin.isTTY||!process.stdout.isTTY)await expect(interactiveInstall('codex','npm',env)).rejects.toThrow(/交互终端/);
});
