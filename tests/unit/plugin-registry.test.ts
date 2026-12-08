import {expect,it} from 'vitest';
import {registerRundoPlugins,type RundoPlugin,type RundoPluginContext} from '../../packages/sdk/src/index.ts';

const auth={async authenticate(){return {tenant:'tenant-test',actor:'fixture'};}};
const asPlugin=(id:string,setup:RundoPlugin['setup']):RundoPlugin=>({id,apiVersion:1,setup});

it('namespaces registrations, returns metadata only and closes registration after setup',async()=>{
  let context:RundoPluginContext|undefined;
  const registry=await registerRundoPlugins([
    {id:'acme',plugin:asPlugin('acme',async ctx=>{
      context=ctx;
      await Promise.resolve();
      ctx.registerAuthProvider('primary',auth);
    })},
    {id:'other',plugin:asPlugin('other',ctx=>ctx.registerAuthProvider('primary',auth))},
  ]);
  expect(registry.list()).toEqual([
    {pluginId:'acme',kind:'auth',name:'primary',id:'acme:primary'},
    {pluginId:'other',kind:'auth',name:'primary',id:'other:primary'},
  ]);
  expect(Object.isFrozen(registry.list())).toBe(true);
  expect(Object.isFrozen(registry.list()[0])).toBe(true);
  expect(registry.get('auth','primary')).toBeUndefined();
  expect(await registry.get('auth','acme:primary')?.authenticate(new Request('https://fixture.invalid'))).toEqual({tenant:'tenant-test',actor:'fixture'});
  expect(()=>context?.registerAuthProvider('late',auth)).toThrow('扩展加载或注册失败');
  expect(registry.get('auth','acme:late')).toBeUndefined();
});

it('fails closed on invalid version, duplicate plugin, and partial setup',async()=>{
  const id='acme',make=(setup:RundoPlugin['setup'])=>({id,plugin:asPlugin(id,setup)});
  await expect(registerRundoPlugins([{id,plugin:{id,apiVersion:2,setup(){}}}])).rejects.toThrow('扩展加载或注册失败');
  await expect(registerRundoPlugins([make(()=>{}),make(()=>{})])).rejects.toThrow('扩展加载或注册失败');
  await expect(registerRundoPlugins([make(ctx=>{
    ctx.registerAuthProvider('good',auth);
    try{ctx.registerAuthProvider('good',auth);}catch{/* This does not authorize a partial result. */}
  })])).rejects.toThrow('扩展加载或注册失败');
  await expect(registerRundoPlugins([make(ctx=>ctx.registerDriver('broken',{
    capabilities:{protocolVersion:1,execution:'hosted',recoveryLookup:true,cancellation:false},
    async start(){return {externalId:'fixture'};},async getStatus(){return {state:'running'};},
  }))])).rejects.toThrow('扩展加载或注册失败');
});
