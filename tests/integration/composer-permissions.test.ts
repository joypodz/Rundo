import {randomUUID} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {pinCodexFile} from '../../packages/agent-drivers/src/node/codex-launch.ts';
import {expect,it,vi} from 'vitest';
import {composerCodex} from '../helpers/runtime-proof/composer-codex.ts';
import {directoryLab} from '../helpers/runtime-proof/directory.ts';

it.each([
  ['ask','on-request','user','workspaceWrite'],
  ['auto','on-request','auto_review','workspaceWrite'],
  ['full','never','user','dangerFullAccess'],
] as const)('binds %s review to the actual Codex turn and one approved launch',async(permission,policy,reviewer,sandbox)=>{
  const kit=await composerCodex(),{server:s}=kit;
  try{
    const {composer,sendTarget}=await s.get('?view=chat');
    expect(composer.primary).toMatchObject({codex:true,label:'Codex',available:true});
    expect(composer.scope).toMatch(/^[a-f0-9]{64}$/);
    expect(await kit.methods()).toEqual([]);
    const inventory=await (await s.call('/acp-options',{forRevision:composer.primary.revision})).json();
    expect(inventory.permissions).toEqual(['ask','auto','full']);
    const input={messageId:randomUUID(),text:'Only a synthetic check',reviewScope:sendTarget.id,reviewRevision:composer.primary.revision,
      acpChoice:{catalogId:inventory.catalogId,model:{configId:'model',value:'fixture'},effort:{configId:'reasoning_effort',value:'medium'},permission}};
    expect((await s.call('',input,{origin:'https://other.invalid'})).status).toBe(403);
    const created=await s.call('',input);
    expect(created.status).toBe(201);
    const {task,sendReview}=await created.json();
    expect(task.acpSelection.permission).toBe(permission);
    expect(Boolean(sendReview)).toBe(permission==='auto');
    expect((await s.call('',{...input,acpChoice:{...input.acpChoice,permission:permission==='auto'?'ask':'auto'}})).status).toBe(409);
    expect(await (await s.call('',input)).json()).not.toHaveProperty('sendReview');
    const approve={approvalId:task.approval.id,actionDigest:task.approval.actionDigest,decision:'approve'};
    const path='/'+task.id+'/approval';
    const full={...approve,confirmAccess:'full'};
    expect((await s.call(path,permission==='full'?approve:full)).status).toBe(409);
    if(permission==='full')expect((await s.call(path,full,{origin:'https://other.invalid'})).status).toBe(409);
    await s.runtime.pump();expect(await kit.policies()).toEqual([]);
    expect((await s.call(path,permission==='full'?full:approve)).status).toBe(200);
    await vi.waitFor(async()=>{
      await s.runtime.pump();
      expect((await s.get('/'+task.id)).task.state).toBe('succeeded');
    },{timeout:8000});
    expect(await kit.policies()).toEqual([{policy,reviewer,sandbox,...(permission==='full'?{}:{network:false})}]);
    expect((await kit.methods()).filter(m=>m==='turn/start')).toHaveLength(1);
  }finally{await kit.close();}
});

it('sends the selected effort and speed to the pinned Codex turn only after approval',async()=>{
  const kit=await composerCodex(),{server:s}=kit;
  try{
    const {composer}=await s.get('?view=chat');
    const inventory=await (await s.call('/acp-options',{forRevision:composer.primary.revision})).json();
    expect(inventory.fast).toBe(false);
    expect(inventory.efforts.map((it:{value:string})=>it.value)).toEqual(['low','medium','high','xhigh']);
    const model={configId:'model',value:'fixture'},effort={configId:'reasoning_effort',value:'xhigh'};
    const acpChoice={catalogId:inventory.catalogId,model,effort,fast:true,permission:'ask'};
    const input={messageId:randomUUID(),text:'Only a synthetic check',acpChoice};
    expect((await s.call('',{...input,acpChoice:{...acpChoice,model:{...model,value:'fixture-plus'}}})).status).toBe(409);
    const created=await s.call('',input);
    expect(created.status).toBe(201);
    const {task}=await created.json();
    expect(task.acpSelection).toMatchObject({model,effort,fast:true,permission:'ask'});
    expect((await kit.methods()).includes('turn/start')).toBe(false);
    expect((await s.approve(task.id)).status).toBe(200);
    await vi.waitFor(async()=>{
      await s.runtime.pump();
      expect((await s.get('/'+task.id)).task.state).toBe('succeeded');
    },{timeout:8000});
    expect((await kit.methods()).filter(m=>m.startsWith('settings-'))).toEqual(['settings-["fixture","xhigh","fast"]']);
  }finally{await kit.close();}
});

it('does not assign Codex rights or presets to a custom ACP program supplied via --adapter',async()=>{
  const lab=await directoryLab();
  const wrapper=join(lab.dir,'custom.mjs'),[peer,,log]=lab.config.agent.args;
  await writeFile(wrapper,"process.argv.push('api-flow',"+JSON.stringify(log)+");await import("+
    JSON.stringify(pathToFileURL(peer!).href)+");");
  const adapter=pinCodexFile(wrapper,'adapter');
  const s=await lab.start({...lab.config,agent:{...lab.config.agent,label:'Codex',args:[wrapper],codexLaunch:{adapter}}});
  try{
    const {composer}=await s.get('?view=chat');
    expect(composer.primary.codex).toBe(false);
    const input={messageId:randomUUID(),text:'synthetic'};
    for(const permission of ['ask','auto','full'])
      expect((await s.call('',{...input,acpPreset:{revision:composer.primary.revision,permission}})).status).toBe(409);
    const {task}=await (await s.call('',input)).json();
    expect(task.acpSelection).toBeUndefined();
    expect(await lab.primary()).toEqual([]);
    expect((await s.approve(task.id)).status).toBe(200);
    await vi.waitFor(async()=>{
      await s.runtime.pump();
      expect((await s.get('/'+task.id)).task.state).toBe('succeeded');
    },{timeout:6000});
    expect((await lab.primary()).filter(m=>m.method==='session/prompt')).toHaveLength(1);
  }finally{await s.close();await lab.close();}
});

it('scopes preferences to a registration, resolves reasoning for the requested model and refuses invented privileges',async()=>{
  const lab=await directoryLab(),s=await lab.start();
  try{
    const {composer,sendTarget}=await s.get('?view=chat');
    expect(await (await s.call('?view=chat',undefined,{origin:'https://other.invalid'})).json()).not.toHaveProperty('composer');
    expect(JSON.stringify(composer)).not.toContain(lab.dir);
    const {id,revision}=composer.items[0],agentChoice={id,revision};
    const model={configId:'engine',value:'fixture/b'};
    expect((await s.call('/acp-options',{forRevision:revision})).status).toBe(409);
    expect((await s.call('/acp-options',{agentChoice,forModel:model},{origin:'https://other.invalid'})).status).toBe(403);
    const catalog=await (await s.call('/acp-options',{agentChoice,forRevision:revision,forModel:model})).json();
    expect(catalog.effortModel).toEqual(model);
    expect(catalog.efforts.map((e:{value:string})=>e.value)).toEqual(['light','heavy']);
    const acpChoice={model,effort:{configId:'depth',value:'heavy'},catalogId:catalog.catalogId};
    const body={messageId:randomUUID(),text:'synthetic',agentChoice,reviewScope:sendTarget.id,reviewRevision:revision,acpChoice};
    expect((await s.call('',{...body,acpChoice:{...acpChoice,permission:'full'}})).status).toBe(409);
    const created=await (await s.call('',body)).json();
    expect(created.sendReview).toMatchObject({revision,messageId:body.messageId});
    expect(created.task.approval.state).toBe('pending');
    expect(created.task.agentTarget).toMatchObject(agentChoice);
    expect(await (await s.call('',body)).json()).not.toHaveProperty('sendReview');
    expect((await lab.other()).filter(frame=>frame.method==='session/prompt')).toHaveLength(0);
  }finally{await s.close();await lab.close();}
});

it.each(['approve','reject'] as const)('answers one live Codex command with a single %s and projects nothing into the conversation',async decision=>{
  const kit=await composerCodex(true),{server:s}=kit;
  try{
    const {composer}=await s.get('?view=chat');
    const {task}=await (await s.call('',{messageId:randomUUID(),text:'Only a synthetic check',
      acpPreset:{revision:composer.primary.revision,permission:'ask'}})).json();
    const route='/'+task.id+'/operation-approval';
    expect(await kit.methods()).toEqual([]);
    expect((await s.approve(task.id)).status).toBe(200);
    await s.runtime.pump();
    await vi.waitFor(async()=>expect((await s.get('/'+task.id)).task.operationPending).toBe(true),{timeout:4000});
    const summary=await s.get('?view=chat'),attention=await s.get('/activity?lane=attention');
    expect(summary.items[0].attention).toBe('operation');
    expect(attention.items[0].attention).toBe('operation');
    expect(JSON.stringify([summary,attention,await s.get('/'+task.id)])).not.toMatch(/echo synthetic-check|private tool reason|rawInput/);
    expect((await s.call(route,undefined,{origin:'https://other.invalid'})).status).toBe(403);
    const {ticket}=await s.get(route);
    expect(ticket).toEqual({id:expect.any(String),workspace:'lab',expiresAt:expect.any(Number),command:'echo synthetic-check'});
    expect((await s.call(route,{id:randomUUID(),decision})).status).toBe(409);
    expect((await s.call(route,{id:ticket.id,decision},{origin:'https://other.invalid'})).status).toBe(403);
    expect((await s.call(route,{id:ticket.id,decision})).status).toBe(200);
    expect((await s.call(route,{id:ticket.id,decision})).status).toBe(409);
    await vi.waitFor(async()=>{
      await s.runtime.pump();
      expect((await s.get('/'+task.id)).task.state).toBe('succeeded');
    },{timeout:5000});
    expect((await kit.methods()).filter(m=>m.startsWith('decision-'))).toEqual([decision==='approve'?'decision-accept':'decision-cancel']);
    expect(JSON.stringify(await s.get('/'+task.id+'/output?after=0'))).not.toMatch(/echo synthetic-check|private tool reason|rawInput/);
  }finally{await kit.close();}
});
