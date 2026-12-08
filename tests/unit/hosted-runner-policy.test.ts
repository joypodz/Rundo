import assert from 'node:assert/strict';
import {test} from 'vitest';
import {approveHostedPlan,matchesHostedIsolation,proposeHostedPlan} from '../../apps/server/src/cloud-runner/policy.ts';

const d=(n:string)=>n.repeat(64);
const principal={tenant:'test',actor:'owner'};
const intent={principal,taskId:'task1',agentId:'approved-agent',workspaceId:'scratch-id',templateId:'locked-template',
  taskDigest:d('a'),cause:'schedule',mode:'readonly',limits:{seconds:60,maxCredits:120}};
const policy={principal,agentId:intent.agentId,workspaceId:intent.workspaceId,templateId:intent.templateId,
  revision:d('b'),imageDigest:d('c'),allowInteractive:true,limits:{seconds:120,maxCredits:240},creditsPerSecond:2};

test('Hosted plans pin exact template and workspace, force readonly for scheduled work, and never request egress or secrets',()=>{
  const plan=proposeHostedPlan(intent,policy);
  assert.deepEqual(plan,{actionDigest:plan.actionDigest,taskId:'task1',agentId:'approved-agent',workspaceId:'scratch-id',
    templateId:'locked-template',imageDigest:d('c'),mode:'readonly',seconds:60,reservedCredits:120,network:'none',credentials:'none',snapshot:'none'});
  for(const input of [
    {...intent,mode:'interactive'}, {...intent,mode:'autonomous'}, {...intent,workspaceId:'/workspace/A'},
    {...intent,workspaceId:'other'}, {...intent,templateId:'other'}, {...intent,agentId:'other'},
    {...intent,principal:{...principal,actor:'other'}}, {...intent,env:{TOKEN:'fake-secret'}},
    {...intent,egress:['example.invalid']}, {...intent,limits:{seconds:60,maxCredits:119}},
    {...intent,limits:{seconds:121,maxCredits:240}}, {...intent,limits:{seconds:60,maxCredits:241}},
  ])assert.throws(()=>proposeHostedPlan(input,policy),/未获得有效授权/);
  const interactive={...intent,mode:'interactive',cause:'manual'};
  assert.equal(proposeHostedPlan(interactive,policy).mode,'interactive');
  assert.throws(()=>proposeHostedPlan(interactive,{...policy,allowInteractive:false}),/未获得有效授权/);
});

test('Hosted approval cannot be reused after expiry or policy, task, limits, and image changes',()=>{
  const plan=proposeHostedPlan(intent,policy);
  const approval={actionDigest:plan.actionDigest,decision:'approve',validUntil:200};
  assert.deepEqual(approveHostedPlan(intent,policy,approval,199),plan);
  assert.throws(()=>approveHostedPlan(intent,policy,approval,200),/未获得有效授权/);
  assert.throws(()=>approveHostedPlan(intent,policy,{...approval,decision:'reject'},199),/未获得有效授权/);
  assert.throws(()=>approveHostedPlan({...intent,taskId:'other'},policy,approval,199),/未获得有效授权/);
  assert.throws(()=>approveHostedPlan({...intent,taskDigest:d('d')},policy,approval,199),/未获得有效授权/);
  assert.throws(()=>approveHostedPlan({...intent,limits:{...intent.limits,maxCredits:130}},policy,approval,199),/未获得有效授权/);
  assert.throws(()=>approveHostedPlan(intent,{...policy,imageDigest:d('d')},approval,199),/未获得有效授权/);
  assert.throws(()=>approveHostedPlan(intent,{...policy,revision:d('d')},approval,199),/未获得有效授权/);
});

test('Hosted isolation check refuses drift and late or excessively long lifetimes',()=>{
  const plan=proposeHostedPlan(intent,policy);
  const observation={imageDigest:plan.imageDigest,mode:plan.mode,workspaceId:plan.workspaceId,actionDigest:plan.actionDigest,
    network:'none',credentials:'none',snapshot:'none',expiresAt:61_000};
  assert.equal(matchesHostedIsolation(plan,observation,1000,1001),true);
  for(const change of [
    {imageDigest:d('d')},{workspaceId:'other'},{actionDigest:d('d')},{mode:'interactive'},
    {network:'default'},{credentials:'injected'},{snapshot:'saved'},{expiresAt:61_001},{expiresAt:1001},
  ])assert.equal(matchesHostedIsolation(plan,{...observation,...change},1000,1001),false);
  assert.equal(matchesHostedIsolation(plan,observation,1000,999),false);
});
