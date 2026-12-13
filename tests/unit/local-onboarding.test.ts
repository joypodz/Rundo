import {realpathSync} from 'node:fs';
import {describe,expect,it} from 'vitest';
import {parseEntry,refreshable,withCodexHttps} from '../../apps/server/src/terminal/local-onboarding.ts';
import {canAutoOpen,openBrowser} from '../../apps/server/src/terminal/open-browser.ts';

describe('the installed rundo command',()=>{
  it('uses the same local client for guided setup, normal use and an explicit program refresh',()=>{
    expect(parseEntry([])).toMatchObject({command:'open',noOpen:false});
    expect(parseEntry(['--no-open'])).toMatchObject({command:'open',noOpen:true});
    expect(parseEntry(['setup','--workspace','/work','--codex-path','/bin/codex'])).toMatchObject({workspace:'/work',native:'/bin/codex'});
    expect(parseEntry(['setup','--refresh'])).toMatchObject({command:'setup',refresh:true,workspace:undefined});
    expect(parseEntry(['try','--codex'])).toMatchObject({command:'try'});
    expect(parseEntry(['--codex-https']).codexHttps).toBe(true);
    expect(parseEntry(['start','--codex-https']).codexHttps).toBe(true);
    expect(parseEntry(['try','--codex','--codex-https']).codexHttps).toBe(true);
  });
  it.each([['--workspace','/work'],['setup','--workspace','/'],['start','--codex-path','/new'],
    ['--codex-https','--codex-https'],['doctor','--codex-https'],['setup','--codex-https'],
    ['try','--codex','--adapter','/other.js','--codex-https'],
    ['setup','--refresh','--workspace','/work'],['doctor','--no-open'],['setup','--adapter','/bridge.js'],
    ['setup','--workspace','../work'],['--no-open','--no-open'],['try','--codex','--adapter','/entry.js','--codex-path','/native']])
    ('rejects conflicting or ambiguous setup parameters starting with %s',(...args)=>{
      expect(()=>parseEntry(args)).toThrow('命令或选项无效');
    });
  it.skipIf(!process.getuid)('refuses to refresh modified, shared or advanced registrations',()=>{
    const revision='a'.repeat(64);
    const agent={label:'Codex',workspace:'local-codex',root:'/work',executable:'/usr/bin/node',
      args:['/bridge.mjs'],searchPath:[...new Set([realpathSync('/usr/bin'),realpathSync('/bin')])],codexLaunch:{adapter:{path:'/bridge.mjs',revision},native:{path:'/codex',revision}}};
    const base={directory:'/state',owner:'local-owner',tenant:'local',port:0,agent};
    expect(refreshable(base,'/state')).toBe(true);
    expect(withCodexHttps(base,'/state').agent.codexLaunch.transport).toBe('openai-https');
    expect(agent.codexLaunch).not.toHaveProperty('transport');
    expect(()=>withCodexHttps({...base,additionalAgents:[]},'/state')).toThrow('默认');
    for(const value of [null,{},[],{...base,owner:'another'},{...base,port:8100},{...base,additionalAgents:[]},
      {...base,agent:{...agent,searchPath:['/custom']}},{...base,agent:{...agent,args:['/other.js']}},{...base,agent:{...agent,gitRollback:'exclusive-worktree'}}])
      expect(refreshable(value,'/state')).toBe(false);
    expect(refreshable(base,'/other')).toBe(false);
  });
  it('opens a browser only locally in an interactive desktop environment',()=>{
    expect(canAutoOpen({})).toBe(true);
    for(const field of ['CI','SSH_TTY','SSH_CONNECTION','SSH_CLIENT'])expect(canAutoOpen({[field]:'1'})).toBe(false);
    for(const value of ['file:///tmp/file','https://example.invalid','http://127.0.0.1:8080@example.invalid/','http://localhost:1'])
      expect(()=>openBrowser(value,()=>{})).toThrow();
  });
});
