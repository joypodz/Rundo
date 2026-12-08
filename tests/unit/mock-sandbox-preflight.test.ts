import assert from 'node:assert/strict';
import {test} from 'vitest';
import {checkMockSandbox} from '../helpers/server/legacy-preview/cloud-runner/mock-sandbox-preflight.ts';
import type {SandboxInstance,SandboxProvider,SandboxScope} from '../../packages/protocol/src/sandbox.ts';

const who={tenant:'Fixture / 工程',actor:'Owner'},lease='lease-1';
const good={exitCode:0,stdout:'synthetic status only',stderr:'',mockOnly:true};
function fixture(hooks:Partial<SandboxInstance>={}){
  const calls:string[]=[],scopes:SandboxScope[]=[];
  const sandbox:SandboxInstance={
    id:'fixture-sandbox-local',mode:'read-only',
    async exec(input){calls.push('exec');assert.deepEqual(input,{operation:'fixture-status',timeoutMs:60});return good;},
    async readFile(){throw Error('unexpected read');},
    async writeFile(){throw Error('unexpected write');},
    async pause(){throw Error('unexpected pause');},
    async destroy(){calls.push('destroy');},
    ...hooks,
  };
  const provider:SandboxProvider={providerName:'mock',
    async create(scope,options){calls.push('create');scopes.push(scope);assert.deepEqual(options,{mode:'read-only',ttlMs:60});return sandbox;},
    async resume(){throw Error('unexpected resume');},
  };
  return {provider,calls,scopes};
}

test('preflight never probes external providers or starts after deadline or abort',async()=>{
  const {provider,calls}=fixture();
  const signal=AbortSignal.timeout(500);
  await assert.rejects(checkMockSandbox({...provider,providerName:'docker'},who,lease,160,signal,()=>100),/只允许 Mock/);
  await assert.rejects(checkMockSandbox(provider,who,lease,100,signal,()=>100),/已失效/);
  await assert.rejects(checkMockSandbox(provider,who,lease,160,AbortSignal.abort(new Error('stop')),()=>100),/stop/);
  assert.deepEqual(calls,[]);
});

test('preflight binds case-sensitive principal and exact lease, then always destroys the fixture',async()=>{
  const {provider,calls,scopes}=fixture(),signal=new AbortController().signal;
  await checkMockSandbox(provider,who,lease,160,signal,()=>100);
  await checkMockSandbox(provider,{...who,actor:'owner'},lease,160,signal,()=>100);
  assert.deepEqual(calls,['create','exec','destroy','create','exec','destroy']);
  assert.equal(scopes[0].tenant,scopes[1].tenant);
  assert.notEqual(scopes[0].actor,scopes[1].actor);
  assert.equal(scopes[0].leaseId,lease);
  assert.match(scopes[0].tenant,/^t[a-f0-9]{62}$/);
  assert.match(scopes[0].actor,/^a[a-f0-9]{62}$/);
});

test('preflight rejects bad evidence, late replies and failed cleanup',async()=>{
  const clock={value:100},signal=new AbortController().signal;
  const run=(provider:SandboxProvider)=>checkMockSandbox(provider,who,lease,160,signal,()=>clock.value);
  const wrong=fixture({async exec(){return {...good,mockOnly:false};}});
  await assert.rejects(run(wrong.provider),/状态无效/);
  assert.deepEqual(wrong.calls,['create','destroy']);
  const late=fixture({async exec(){clock.value=160;return good;}});
  await assert.rejects(run(late.provider),/已失效/);
  assert.deepEqual(late.calls,['create','destroy']);
  clock.value=100;
  const cleanup=fixture({async destroy(){throw Error('cleanup incomplete');}});
  await assert.rejects(run(cleanup.provider),/cleanup incomplete/);
});
