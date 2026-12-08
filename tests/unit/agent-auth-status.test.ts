import {expect,it} from 'vitest';
import {agentCommand} from '../../apps/cli/src/commands/agent.ts';
import {readNativeAuthStatus} from '../../apps/cli/src/commands/agent-auth-status.ts';

it('classifies supported native login reports without returning any report fields',()=>{
  expect(readNativeAuthStatus('codex',{code:0,output:'\nLogged in using ChatGPT\nAccount email: fixture'})).toBe('signed-in');
  expect(readNativeAuthStatus('codex',{code:1,output:'Not logged in\n'})).toBe('signed-out');
  expect(readNativeAuthStatus('codex',{code:1,output:'Error checking login status: fixture'})).toBe('unknown');
  expect(readNativeAuthStatus('codex',{code:0,output:'unexpected help'})).toBe('unknown');
  expect(readNativeAuthStatus('claude-code',{code:0,output:'{"loggedIn":true,"email":"fixture"}'})).toBe('signed-in');
  expect(readNativeAuthStatus('claude-code',{code:1,output:'{"loggedIn":false}'})).toBe('signed-out');
  expect(readNativeAuthStatus('claude-code',{code:0,output:'{"loggedIn":false}'})).toBe('unknown');
  expect(readNativeAuthStatus('claude-code',{code:1,output:'unsupported command'})).toBe('unknown');
});

it('never treats native authentication or an adapter installation as proof of ACP authentication',async()=>{
  expect(await agentCommand(['auth','qoder'],process.cwd(),{PATH:''}))
    .toEqual({name:'qoder',nativeAuthStatus:'not-supported',acpAuthStatus:'not-checked'});
  expect(await agentCommand(['plan','codex'],process.cwd(),{PATH:''}))
    .toMatchObject({name:'codex',available:false,authStatus:'not-checked'});
  await expect(agentCommand(['auth','arbitrary'],process.cwd(),{PATH:''})).rejects.toThrow('未知内置 Agent');
});
