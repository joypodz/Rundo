import {Hono} from 'hono';

export function mockAgentCatalog(read:()=>Promise<unknown[]>){
  const app=new Hono();
  app.get('/v1/mock/agents',async c=>{
    try{return c.json({agents:await read(),declarationOnly:true,executionEnabled:false});}
    catch{return c.json({error:'本机 Agent 清单无法安全读取'},503);}
  });
  return app;
}

export const webAgentCatalogHtml=`
<section aria-labelledby="catalog-heading"><h2 id="catalog-heading">本机 Agent 清单</h2>
<p>只显示已登记的声明，不运行命令或连接声明里的 URL。</p>
<button id="catalog-read" disabled>读取已登记 Agent</button><pre id="catalog-output"></pre></section>`;

export const webAgentCatalogScript=String.raw`
function resetCatalog(){by('catalog-output').textContent='';}
function catalogControls(ready){by('catalog-read').disabled=!ready;}
function decodeWebAgentCatalog(result){
  if(result?.declarationOnly!==true||result.executionEnabled!==false||!Array.isArray(result.agents)||result.agents.length>256)
    throw Error('catalog');
  const name=/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
  return result.agents.map(row=>{
    const capabilities=row?.capabilities;
    if(!row||typeof row.name!=='string'||row.name.length>64||!name.test(row.name)||
      !(row.runtime==='local'?row.driver==='acp':row.runtime==='cloud'&&['http-sse','webhook'].includes(row.driver))||
      !Array.isArray(capabilities?.tags)||capabilities.tags.length>32||
      !capabilities.tags.every(tag=>typeof tag==='string'&&tag.length<=64&&name.test(tag))||
      !['low','medium','high'].includes(capabilities.costTier)||typeof capabilities.supportsSteer!=='boolean')throw Error('manifest');
    return {name:row.name,driver:row.driver,runtime:row.runtime,tags:capabilities.tags,
      costTier:capabilities.costTier,supportsSteer:capabilities.supportsSteer,declaredOnly:true};
  });
}
by('catalog-read').addEventListener('click',()=>act(async run=>{
  const agents=decodeWebAgentCatalog(await request(run,'/v1/mock/agents'));
  by('catalog-output').textContent=JSON.stringify(agents,null,2);
  return agents.length?'已读取声明。没有启动 Agent。':'暂未登记 Agent；可用 CLI 登记清单。';
}));
`;
