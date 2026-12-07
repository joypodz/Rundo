export const webAgentCatalogHtml=`
<section aria-labelledby="catalog-heading"><h2 id="catalog-heading">本机 Agent 清单</h2>
<p>只显示已登记的声明，不运行命令、不连接声明里的 URL，也不提供真实登录入口。</p>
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
    const auth=row.authPresentation;
    let authPresentation;
    if(auth!==undefined){
      if(!auth||!['native-login','api-key','oauth','bearer-header'].includes(auth.authType)||
        !Array.isArray(auth.fields)||auth.fields.length>8||
        !auth.fields.every(field=>field&&['secret','url','text'].includes(field.kind)&&typeof field.required==='boolean')||
        (auth.authType==='native-login'&&(row.runtime!=='local'||auth.fields.length))||
        (['api-key','bearer-header'].includes(auth.authType)&&!auth.fields.some(field=>field.kind==='secret')))throw Error('auth declaration');
      authPresentation={authType:auth.authType,fields:auth.fields.map(({kind,required})=>({kind,required}))};
    }
    return {name:row.name,driver:row.driver,runtime:row.runtime,tags:capabilities.tags,
      ...(authPresentation?{authPresentation}:{}),
      costTier:capabilities.costTier,supportsSteer:capabilities.supportsSteer,declaredOnly:true};
  });
}
by('catalog-read').addEventListener('click',()=>act(async run=>{
  const agents=decodeWebAgentCatalog(await request(run,'/v1/mock/agents'));
  const modes={'native-login':'本机登录（未检测登录状态）','api-key':'API 密钥','oauth':'OAuth','bearer-header':'Bearer 令牌'};
  const fieldLabels={secret:'密钥',url:'端点地址',text:'文本参数'};
  by('catalog-output').textContent=agents.map(({name,driver,runtime,tags,authPresentation})=>{
    const lines=[name+' · '+driver+' · '+(runtime==='local'?'本机':'托管声明'),
      '标签：'+(tags.join('、')||'未声明')];
    if(authPresentation){
      lines.push('认证声明：'+modes[authPresentation.authType]+'（不接收凭据）');
      lines.push(...authPresentation.fields.map(({kind,required})=>'  '+fieldLabels[kind]+(required?'（必填声明）':'（选填声明）')));
    }
    return lines.join('\n');
  }).join('\n\n');
  return agents.length?'已读取声明。没有启动 Agent。':'暂未登记 Agent；可用 CLI 登记清单。';
}));
`;
