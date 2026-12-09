import {makeAcpFixtureApp} from '../../tests/helpers/acp-fixture-app.ts';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {PassThrough} from 'node:stream';
import {AcpMockDriver} from '../../tests/helpers/agent-drivers/acp-mock-driver.ts';
import {JsonLineRpc} from '../../packages/agent-drivers/src/transport/json-line-rpc.ts';
import {Ledger} from '../../tests/helpers/server/data/index.ts';
import {WebChannelSource} from '../../tests/helpers/protocol/preview.ts';
import {ControlPlane} from '../../tests/helpers/server/legacy-preview/control-plane.ts';
import {listenFixtureWeb} from '../../tests/helpers/contract/loopback-web.ts';

const owner={tenant:'browser-proof',actor:'owner'};
export async function startSyntheticAcpBrowserFixture(allowChoice=false){
  if(process.env.RUNDO_WEB_ASSETS!=='built')throw Error('合成浏览器夹具需要构建版资产');
  const {makeApp}=await import('../../tests/helpers/server/legacy-preview/app.ts');
  const ledger=new Ledger(':memory:'),token=randomBytes(32).toString('hex');
  const interactions:string[]=[];
  const options=(model='a',effort='quick')=>[
    {configId:'fixture-model',name:'模型配置',category:'model',type:'select',currentValue:model,
      options:[{value:'a',name:'示例模型甲'},{value:'b',name:'示例模型乙'}]},
    {configId:'fixture-effort',name:'推理配置',category:'thought_level',type:'select',currentValue:effort,
      options:[{value:'quick',name:'示例快速'},{value:'deep',name:'示例深入'}]},
  ];
  const wires:{change():void;disconnect():void}[]=[];
  let unexpected=false;
  const driver=new AcpMockDriver('/fixture/rundo-browser',observe=>{
    const input=new PassThrough(),output=new PassThrough(),sessionId='fixture-'+randomUUID();
    let model='a',effort='quick';
    const rpc=new JsonLineRpc(input,output,'jsonrpc',observe);
    const send=(frame:unknown)=>input.write(JSON.stringify(frame)+'\n');
    const update=(data:unknown)=>send({jsonrpc:'2.0',method:'session/update',params:{sessionId,update:data}});
    const disconnect=()=>rpc.close();
    wires.push({change:()=>{model='b';effort='deep';update({sessionUpdate:'config_option_update',configOptions:options(model,effort)});},disconnect});
    output.on('data',chunk=>{
      try{
        const frame=JSON.parse(String(chunk));
        const reply=(result:unknown)=>send({jsonrpc:'2.0',id:frame.id,result});
        interactions.push(frame.method);
        if(frame.method==='initialize'){
          assert.equal(frame.params.protocolVersion,2);
          reply({protocolVersion:2,capabilities:{session:{}},info:{name:'synthetic-fixture',version:'2'}});
        }else if(frame.method==='session/new'){
          assert.deepEqual(frame.params,{cwd:'/fixture/rundo-browser',mcpServers:[]});
          reply({sessionId,configOptions:options()});
        }else if(frame.method==='session/prompt'){
          assert.equal(frame.params.sessionId,sessionId);
          assert.deepEqual(frame.params.prompt,[{type:'text',text:'synthetic metadata-only fixture'}]);
          reply({messageId:'fixture-only'});
          update({sessionUpdate:'state_update',state:'running'});
        }else if(allowChoice&&frame.method==='session/set_config_option'){
          const {sessionId:requested,configId,type,value}=frame.params;
          assert.equal(requested,sessionId);assert.equal(type,'id');
          if(configId==='fixture-model'&&['a','b'].includes(value))model=value;
          else if(configId==='fixture-effort'&&['quick','deep'].includes(value))effort=value;
          else throw Error('unexpected choice');
          reply({configOptions:options(model,effort)});
        }else throw Error('unexpected synthetic interaction');
      }catch{unexpected=true;disconnect();}
    });
    return {kind:'synthetic-acp-wire' as const,rpc,connected:()=>rpc.isOpen()};
  },{allowSyntheticModelChoice:allowChoice});
  const api=new ControlPlane(ledger,driver,'acp-browser-proof');
  try{
    const ids=[];
    for(let i=0;i<2;i++){
      const {task}=api.receive(owner,{...WebChannelSource,messageId:randomUUID(),text:'synthetic metadata-only fixture'});
      if((await api.tick(owner,task.id))?.state!=='running')throw Error('合成会话未开启');
      ids.push(task.id);
    }
    const recorded=JSON.stringify(interactions);
    const bound=await listenFixtureWeb(makeAcpFixtureApp(api,req=>req.headers.get('authorization')==='Bearer '+token?owner:undefined,driver),true);
    return {origin:bound.origin,token,ids,
      change:()=>wires[0]!.change(),disconnect:()=>wires[0]!.disconnect(),
      onlyExpected:()=>!unexpected&&JSON.stringify(interactions.filter(method=>method!=='session/set_config_option'))===recorded&&
        interactions.filter(method=>method==='session/set_config_option').length===(allowChoice?2:0),
      async close(){try{await bound.close();}finally{driver.close();ledger.close();}},
    };
  }catch(error){driver.close();ledger.close();throw error;}
}
