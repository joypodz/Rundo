import {it,expect} from 'vitest';
import {webAcpCatalog,type AcpOptionSource} from '../../apps/server/src/gateway/acp-options.ts';

it('projects the adapter response once so later mutations cannot retarget a ticket or publish arbitrary fields',async()=>{
  const owner={tenant:'a',actor:'owner'},pin={workspace:'project',configurationRevision:'ab'.repeat(32)};
  const model={configId:'provider',value:'m/a'},row={...model,name:'One',current:true};
  const source={models:[row],efforts:[],providerPayload:'PRIVATE_FIXTURE',catalogId:'00'.repeat(32),agentLabel:'untrusted'};
  const gate=webAcpCatalog({...pin,agentLabel:'fixture',current:()=>true,inspect:async()=>source},owner,pin,'local-acp')!;
  try{
    const issued=await gate.discover(owner,new AbortController().signal);
    if(!issued||issued==='busy')throw Error('expected catalog');
    expect(issued.agentLabel).toBe('fixture');
    expect(issued.catalogId).not.toBe(source.catalogId);
    expect(JSON.stringify(issued)).not.toContain('PRIVATE_FIXTURE');
    row.value='m/b';row.name='replacement';
    const {catalogId}=issued;
    expect(issued.models[0]).toEqual({...model,name:'One',current:true});
    expect(Object.isFrozen(issued.models[0]!)).toBe(true);
    expect(gate.bind(owner,'one',{catalogId,model:{...model,value:'m/b'}})).toBeUndefined();
    expect(gate.bind(owner,'one',{catalogId,model})?.model).toEqual(model);
  }finally{gate.close();}
});

it('never issues a choice from an ambiguous inventory or a nested private payload',async()=>{
  const owner={tenant:'a',actor:'owner'},pin={workspace:'project',configurationRevision:'ab'.repeat(32)};
  const model={configId:'provider',value:'m/a',name:'One',current:true};
  for(const models of [[model,{...model,value:'m/b'}],[{...model,current:false}],[{...model,payload:'private'}]]){
    const gate=webAcpCatalog({...pin,agentLabel:'fixture',current:()=>true,inspect:async()=>({models,efforts:[]})},owner,pin,'local-acp')!;
    try{expect(await gate.discover(owner,new AbortController().signal)).toBeUndefined();}finally{gate.close();}
  }
});

it('binds a catalog to owner, current enrollment, original message and monotonic expiry',async()=>{
  const owner={tenant:'a',actor:'owner'},pin={workspace:'project',configurationRevision:'ab'.repeat(32)};
  const model={configId:'provider',value:'m/a'},effort={configId:'depth',value:'e2'};
  let counter=0,current=true,now=1000;
  const source:AcpOptionSource={...pin,agentLabel:'fixture',current:()=>current,inspect:async()=>{
    counter++;return {models:[{...model,name:'one',current:true}],efforts:[{...effort,name:'two',current:true}],effortModel:model};
  }};
  const gate=webAcpCatalog(source,owner,pin,'local-acp',()=>now)!;
  try{
    const other={...owner,tenant:'else'};
    expect(await gate.discover(other,new AbortController().signal)).toBeUndefined();expect(counter).toBe(0);
    const issued=await gate.discover(owner,new AbortController().signal);
    if(!issued||issued==='busy')throw Error('expected catalog');
    const draft={catalogId:issued.catalogId,model,effort};
    expect(gate.bind(other,'one',draft)).toBeUndefined();
    expect(await gate.discover(owner,new AbortController().signal)).toBe('busy');expect(counter).toBe(1);
    const selected=gate.bind(owner,'one',draft);
    expect(selected).toEqual({v:1,configurationRevision:pin.configurationRevision,model,effort});
    expect(gate.bind(owner,'one',draft)).toEqual(selected);
    expect(gate.bind(owner,'two',draft)).toBeUndefined();
    expect(gate.bind(owner,'one',{catalogId:draft.catalogId,model})).toBeUndefined();
    current=false;expect(gate.bind(owner,'one',draft)).toBeUndefined();
    current=true;now=issued.expiresAt;
    expect(gate.bind(owner,'one',draft)).toBeUndefined();
    now=10;expect(gate.bind(owner,'one',draft)).toBeUndefined();
    gate.close();expect(await gate.discover(owner,new AbortController().signal)).toBeUndefined();
  }finally{gate.close();}
});
