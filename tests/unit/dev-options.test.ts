import {mkdir,mkdtemp,realpath,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {describe,expect,it} from 'vitest';
import {locateNativeCodex} from '../../apps/server/src/terminal/native-codex.ts';
import {launchKind,defaultDevKind,parseDevArgs,probeDevCodex} from '../../scripts/dev-options.ts';
import {codexLaunchCurrent,pinCodexFile} from '../../packages/agent-drivers/src/node/codex-launch.ts';

describe('local development selects one runtime',()=>{
  it('only inspects existing registration in explicit auto mode, with CLI over compatible developer settings',async()=>{
    const base=await realpath(await mkdtemp(join(tmpdir(),'rundo-dev-options-')));
    try{
      expect(parseDevArgs(['--driver','codex'],{RUNDO_DEV_DRIVER:'custom',RUNDO_DEV_ADAPTER:'/custom'})).toMatchObject({kind:'codex',entry:undefined});
      expect(parseDevArgs(['--adapter=/cli.js'],{RUNDO_DEV_DRIVER:'codex',RUNDO_DEV_ADAPTER:'/env.js',RUNDO_DEV_CODEX_PATH:'/native'})).toMatchObject({kind:'codex',entry:'/cli.js',native:'/native'});
      expect(parseDevArgs(['--select'],{RUNDO_DEV_DRIVER:'fake',RUNDO_DEV_ADAPTER:'/ignored'})).toMatchObject({select:true,kind:undefined,entry:undefined});
      expect(parseDevArgs(['--driver=fake'],{RUNDO_DEV_ADAPTER:'/implicit-codex.js'})).toMatchObject({kind:'fake',entry:undefined});
      expect(parseDevArgs([],{CODEX_PATH:'/not-a-rundo-setting',RUNDO_TEST_CODEX_ADAPTER:'/ignored'})).toMatchObject({kind:undefined,entry:undefined,native:undefined});
      expect(await defaultDevKind(undefined,{},base)).toBe('codex');
      await mkdir(join(base,'.rundo'));await writeFile(join(base,'.rundo','server.json'),'invalid');
      expect(await defaultDevKind(undefined,{},base)).toBe('registered');
      expect(await launchKind(parseDevArgs([],{}),{},base)).toBe('fake');
      expect(await launchKind(parseDevArgs(['--auto'],{}),{},base)).toBe('registered');
      expect(await launchKind(parseDevArgs(['--chat-model=local:4b'],{}),{},base)).toBe('codex');
      expect(parseDevArgs(['--inspect','--no-open'],{})).toMatchObject({inspect:true,noOpen:true});
      expect(parseDevArgs(['--local-codex'],{})).toMatchObject({kind:'codex',local:true});
      expect(parseDevArgs(['--local-codex','--codex-https'],{})).toMatchObject({kind:'codex',codexHttps:true});
      expect(parseDevArgs(['--local-codex'],{CODEX_CONFIG:'ignored'}).codexHttps).toBe(false);
      expect(await defaultDevKind('fake',{},base)).toBe('fake');
      expect(await defaultDevKind(undefined,{RUNDO_REDIS_URL:'test'},base)).toBe('registered');
    }finally{await rm(base,{recursive:true,force:true});}
  });
  it.each([['--driver=typo'],['--driver=fake','--adapter=/path'],['--driver=qoder','--codex-path=/foo'],
    ['--driver=fake','--driver=fake'],['--select','--driver=codex'],['--doctor','--select'],['--codex-path='],
    ['--auto','--select'],['--auto','--driver=fake'],['--inspect','--local-codex'],['--inspect','--select'],['--local-codex','--driver=codex'],['--no-open','--no-open'],
    ['--codex-https'],['--driver=fake','--codex-https'],['--local-codex','--codex-https','--adapter','/test.js'],
    ['--adapter','relative'],['--driver=custom','--scenario=approval']])('rejects invalid and conflicting flags: %s',(...args)=>{
      expect(()=>parseDevArgs(args,{})).toThrow();
    });
  it('skips runner shims and refuses a broken first installed CLI without falling through',async()=>{
    const base=await realpath(await mkdtemp(join(tmpdir(),'rundo-native-path-')));
    try{
      const shim=join(base,'node_modules','.bin'),bin=join(base,'bin');
      await mkdir(shim,{recursive:true});await mkdir(bin);
      for(const dir of [shim,bin])await writeFile(join(dir,'codex'),'exit 99',{mode:0o700});
      expect(await locateNativeCodex([shim,'relative',bin].join(':'),'linux')).toBe(join(bin,'codex'));
      await expect(locateNativeCodex(shim,'linux')).rejects.toThrow('未找到本机 Codex');
      await symlink(join(base,'missing'),join(base,'codex'));
      await expect(locateNativeCodex([base,bin].join(':'),'linux')).rejects.toThrow('无法执行');
    }finally{await rm(base,{recursive:true,force:true});}
  });
  it('rejects incompatible env at the same priority',()=>{
    expect(()=>parseDevArgs([],{RUNDO_DEV_DRIVER:'fake',RUNDO_DEV_CODEX_PATH:'/bin/codex'})).toThrow();
  });
  it.skipIf(!process.getuid)('classifies native-only installations without executing and never falls back from a bad explicit entry',async()=>{
    const home=await realpath(await mkdtemp(join(tmpdir(),'rundo-dev-discovery-')));
    try{
      const native=join(home,'codex'),entry=join(home,'adapter.js');await writeFile(native,'exit 99',{mode:0o700});
      const found=await probeDevCodex(undefined,undefined,{PATH:home},home);
      expect(found.reason).toContain('检测到本机 codex');expect(found.files).toBeUndefined();
      await expect(probeDevCodex(native,undefined,{PATH:home},home)).rejects.toThrow('不是 codex 命令');
      await writeFile(entry,'throw Error()',{mode:0o600});const alias=join(home,'alias');await symlink(native,alias);
      const files=(await probeDevCodex(entry,alias,{PATH:''},home)).files!;
      expect(files.native?.path).toBe(native);expect(codexLaunchCurrent(files,[entry])).toBe(true);
      await writeFile(native,'replacement');expect(codexLaunchCurrent(files,[entry])).toBe(false);
      expect(()=>pinCodexFile(home,'native')).toThrow();
    }finally{await rm(home,{recursive:true,force:true});}
  });
});
