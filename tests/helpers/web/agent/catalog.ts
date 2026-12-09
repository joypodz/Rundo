export const webAgentCatalogHtml=`
<section aria-labelledby="catalog-heading"><h2 id="catalog-heading">本机 Agent 清单</h2>
<p>只显示已登记的声明，不运行命令、不连接声明里的 URL，也不提供真实登录入口。</p>
<div id="catalog-read-controls"><button id="catalog-read" type="button" disabled>读取已登记 Agent</button><pre id="catalog-output" aria-live="polite"></pre></div>
<section id="catalog-web-declarations" hidden aria-labelledby="catalog-web-heading">
<h3 id="catalog-web-heading">登记本机 ACP 模拟声明</h3>
<p>只粘贴清单，不粘贴凭据。先预览，再明确保存。只保存展示字段，不运行命令，也不会加入可引用 Agent。</p>
<form id="catalog-web-form" autocomplete="off">
<label for="catalog-web-manifest">本机 ACP JSON 清单</label>
<textarea id="catalog-web-manifest" spellcheck="false" autocomplete="off" maxlength="16384" required></textarea>
<button id="catalog-web-preview" type="submit" disabled>验证并预览声明</button></form>
<button id="catalog-web-save" type="button" disabled>保存当前模拟声明</button>
<button id="catalog-web-list" type="button" disabled>查看已保存的模拟声明</button>
<pre id="catalog-web-output" aria-live="polite"></pre></section></section>`;

export const webAgentCatalogScript=String.raw`
const declarationPath='/v1/mock/web-agent-declarations',catalogInput=by('catalog-web-manifest');
let catalogEpoch=0,catalogDraft;
let catalogVisit=0,catalogRows=[];
const catalogView=inboxView?globalThis.rundoInboxView.mountCatalog?.(by('catalog-read-controls')):null;
function catalogReadActive(){
  return Boolean(token&&settingsActive&&!by('settings-providers').hidden&&!by('settings-catalog').hidden);
}
function catalogReadControls(ready){
  const readEnabled=Boolean(ready&&catalogReadActive());
  if(catalogView){catalogView.render({readEnabled,rows:catalogRows,read:readCatalog});return;}
  by('catalog-read').disabled=!readEnabled;
  by('catalog-output').textContent=catalogRows.map(row=>[row.title,row.tags,...(row.auth?[row.auth]:[]),...row.fields].join('\n')).join('\n\n');
}
function catalogPanelChange(panel){
  if(panel!=='providers'){catalogVisit++;catalogRows=[];}
  catalogReadControls(Boolean(token&&!operation));
}

function clearCatalogDraft(){
  catalogEpoch++;catalogDraft=undefined;by('catalog-web-output').textContent='';
}
function resetCatalog(){clearCatalogDraft();catalogInput.value='';catalogPanelChange('');}
function catalogControls(ready){
  catalogReadControls(ready);
  const enabled=ready&&!by('catalog-web-declarations').hidden;
  by('catalog-web-list').disabled=!enabled;
  by('catalog-web-preview').disabled=!(enabled&&catalogInput.value.trim());
  by('catalog-web-save').disabled=!(enabled&&catalogDraft&&catalogDraft.expiresAt>Date.now());
}
catalogInput.addEventListener('input',()=>{clearCatalogDraft();controls();});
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
function readCatalog(){
  if(!catalogReadActive()||operation)return;
  const visit=catalogVisit,active=()=>catalogReadActive()&&visit===catalogVisit;
  catalogRows=[];
  return act(async run=>{
    let result;
    try{result=await request(run,'/v1/mock/agents');}
    catch(error){if(!active())return '已离开 Agent 声明分区。';throw error;}
    if(!active())return '已离开 Agent 声明分区。';
    const agents=decodeWebAgentCatalog(result);
    const modes={'native-login':'本机登录（未检测登录状态）','api-key':'API 密钥','oauth':'OAuth','bearer-header':'Bearer 令牌'};
    const fieldLabels={secret:'密钥',url:'端点地址',text:'文本参数'};
    catalogRows=agents.map(({name,driver,runtime,tags,authPresentation})=>({
      title:name+' · '+driver+' · '+(runtime==='local'?'本机声明':'托管声明'),
      tags:'标签：'+(tags.join('、')||'未声明'),
      ...(authPresentation?{auth:'认证声明：'+modes[authPresentation.authType]+'（不接收凭据）'}:{}),
      fields:authPresentation?authPresentation.fields.map(({kind,required})=>fieldLabels[kind]+(required?'（必填声明）':'（选填声明）')):[],
    }));
    return agents.length?'已读取声明。没有启动 Agent。':'暂未登记 Agent；可用 CLI 登记清单。';
  });
}
if(!catalogView)by('catalog-read').addEventListener('click',readCatalog);
function webDeclarations(result){
  if(result?.referenceable!==false)throw Error('not a Web declaration');
  return decodeWebAgentCatalog(result);
}
by('catalog-web-form').addEventListener('submit',event=>{
  event.preventDefault();
  const manifest=catalogInput.value.trim();
  if(by('catalog-web-declarations').hidden||!manifest||new TextEncoder().encode(manifest).length>16_384)return;
  clearCatalogDraft();
  const epoch=catalogEpoch;
  return act(async run=>{
    const result=await request(run,declarationPath+'/preview','POST',{manifest});
    if(epoch!==catalogEpoch||catalogInput.value.trim()!==manifest)return '输入已更改，未保存声明。';
    const agents=webDeclarations(result),declared=agents[0];
    if(agents.length!==1||declared.runtime!=='local'||!uuid.test(result.previewId)||
      !Number.isSafeInteger(result.expiresAt)||result.expiresAt<=Date.now())throw Error('declaration preview');
    catalogDraft={id:result.previewId,name:declared.name,expiresAt:result.expiresAt};
    catalogInput.value='';
    by('catalog-web-output').textContent=JSON.stringify({预览:declared,可运行:false,可引用:false},null,2);
    return '清单已验证，尚未保存。不保留命令或凭据字段值。';
  });
});
by('catalog-web-save').addEventListener('click',()=>{
  const draft=catalogDraft;
  if(!draft||draft.expiresAt<=Date.now()||by('catalog-web-declarations').hidden)return;
  return act(async run=>{
    const result=await request(run,declarationPath+'/save','POST',{previewId:draft.id});
    if(catalogDraft!==draft)return '原预览已关闭。';
    if(result?.name!==draft.name||typeof result.duplicate!=='boolean'||result.declarationOnly!==true||
      result.executionEnabled!==false||result.referenceable!==false)throw Error('declaration receipt');
    clearCatalogDraft();
    by('catalog-web-output').textContent='已保存模拟声明：'+draft.name+'。未验证或连接 Agent。';
    return '已保存模拟声明。';
  });
});
by('catalog-web-list').addEventListener('click',()=>{
  if(by('catalog-web-declarations').hidden)return;
  clearCatalogDraft();
  const epoch=catalogEpoch;
  return act(async run=>{
    const agents=webDeclarations(await request(run,declarationPath));
    if(epoch!==catalogEpoch)return '原声明界面已关闭。';
    by('catalog-web-output').textContent=JSON.stringify({已保存:agents,可运行:false,可引用:false},null,2);
    return '已读取 Web 模拟声明。';
  });
});
`;
