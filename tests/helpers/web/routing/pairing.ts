export const webTaskPairingHtml=`
<section aria-labelledby="pair-heading"><h2 id="pair-heading">Mock 设备配对</h2>
<p>只用于本机模拟；不注册真实设备，也不显示专用连接凭据。</p>
<div id="pair-inventory" hidden>
<button id="pair-nodes-read" type="button" disabled>读取已配对节点</button>
<p id="pair-nodes-status" role="status"></p>
<ul id="pair-nodes-list" aria-label="模拟节点连接状态"></ul></div>
<label for="pair-node">节点名</label><input id="pair-node" maxlength="63" autocomplete="off" placeholder="demo">
<button id="pair-status" disabled>查看配对状态</button>
<button id="pair-issue" disabled>生成两分钟模拟码</button>
<button id="pair-revoke" disabled>撤销配对与旧租约</button>
<p id="pair-issued"></p>
<form id="pair-form" autocomplete="off">
<label for="pair-challenge">挑战 ID</label><input id="pair-challenge" maxlength="36" required spellcheck="false">
<label for="pair-code">六位模拟码</label><input id="pair-code" maxlength="6" type="password" inputmode="numeric" required>
<button id="pair-redeem" type="submit" disabled>兑换模拟码</button></form>
</section>`;

export const webTaskPairingScript=String.raw`
const pairNode=by('pair-node'),pairChallenge=by('pair-challenge'),pairCode=by('pair-code'),pairIssued=by('pair-issued');
const pairInventoryView=inboxView?globalThis.rundoInboxView.mountPairInventory?.(by('pair-inventory')):null;
let pairInventoryVisit=0,pairInventoryStatus='',pairInventoryRows=[];
function pairInventoryActive(){
  return Boolean(token&&settingsActive&&!by('settings-nodes').hidden&&!by('pair-inventory').hidden);
}
function pairInventoryControls(ready){
  const readEnabled=Boolean(ready&&pairInventoryActive());
  if(pairInventoryView){
    pairInventoryView.render({readEnabled,status:pairInventoryStatus,rows:pairInventoryRows,read:readPairInventory});return;
  }
  by('pair-nodes-read').disabled=!readEnabled;
  by('pair-nodes-status').textContent=pairInventoryStatus;
  const list=by('pair-nodes-list');list.textContent='';
  for(const row of pairInventoryRows){
    const li=document.createElement('li');li.textContent=row.nodeId+' · '+row.label;list.append(li);
  }
}
function pairInventoryPanelChange(panel){
  if(panel!=='nodes')clearPairInventory();
  else pairInventoryControls(Boolean(token&&!operation));
}

function clearPairChallenge(){
  pairCode.value='';pairChallenge.value='';pairIssued.textContent='';
}
function clearPairInventory(){
  pairInventoryVisit++;pairInventoryStatus='';pairInventoryRows=[];
  pairInventoryControls(Boolean(token&&!operation));
}
function resetPairing(){
  pairNode.value='';clearPairChallenge();clearPairInventory();
}
function validPairNode(){const id=pairNode.value.trim();return /^[a-z0-9][a-z0-9-]{0,62}$/.test(id)?id:undefined;}
function pairingControls(ready){
  pairInventoryControls(ready);
  const enabled=Boolean(ready&&validPairNode());
  for(const name of ['pair-status','pair-issue','pair-revoke','pair-redeem'])by(name).disabled=!enabled;
}
function readPairInventory(){
  if(!pairInventoryActive()||operation)return;
  clearPairInventory();
  const visit=pairInventoryVisit,active=()=>pairInventoryActive()&&visit===pairInventoryVisit;
  return act(async run=>{
    let result;
    try{result=await request(run,'/v1/mock/pair/nodes');}
    catch(error){if(!active())return '已离开模拟设备分区。';throw error;}
    if(!active())return '已离开模拟设备分区。';
    const labels={offline:'未连接',connected:'已连接，未报告空闲或忙碌',idle:'空闲',busy:'忙碌'};
    const ids=new Set();
    if(result?.v!==1||result.mockOnly!==true||!Array.isArray(result.nodes)||result.nodes.length>16||
      !result.nodes.every(row=>{
        if(!row||typeof row.nodeId!=='string'||!/^[a-z0-9][a-z0-9-]{0,62}$/.test(row.nodeId)||
          !Object.hasOwn(labels,row.state)||ids.has(row.nodeId))return false;
        ids.add(row.nodeId);return true;
      }))throw Error('Mock node inventory');
    pairInventoryRows=result.nodes.map(({nodeId,state})=>({nodeId,label:labels[state]}));
    pairInventoryStatus=result.nodes.length?'已配对 '+result.nodes.length+' 个模拟节点。':'暂无已配对节点。';
    return '已核对模拟连接状态；没有续期或派发。';
  });
}
if(!pairInventoryView)by('pair-nodes-read').addEventListener('click',readPairInventory);
pairNode.addEventListener('input',()=>{clearPairChallenge();controls();});
async function pairAction(run,body){
  const cap=await request(run,'/v1/mock/capabilities');
  if(cap?.mode!=='mock-only'||cap.realProviders!==false||cap.local?.pairing!==true)return undefined;
  return request(run,'/v1/mock/pair','POST',{v:1,...body});
}
by('pair-status').addEventListener('click',()=>{
  const nodeId=validPairNode();if(!nodeId)return;
  return act(async run=>{
    const result=await pairAction(run,{op:'status',nodeId});
    if(!result)return '当前预览不支持模拟配对。';
    if(result.kind!=='status'||typeof result.paired!=='boolean')throw Error('pair state');
    return result.paired?'该节点已模拟配对。':'该节点尚未模拟配对。';
  });
});
by('pair-issue').addEventListener('click',()=>{
  const nodeId=validPairNode();if(!nodeId)return;
  return act(async run=>{
    clearPairChallenge();
    const result=await pairAction(run,{op:'issue',nodeId});
    if(!result)return '当前预览不支持模拟配对。';
    if(result.kind!=='issued'||!uuid.test(result.challengeId)||!/^[0-9]{6}$/.test(result.code)||
      !Number.isSafeInteger(result.expiresAt))throw Error('pair code');
    if(validPairNode()!==nodeId)throw Error('node changed');
    pairChallenge.value=result.challengeId;
    pairIssued.textContent='本次模拟码：'+result.code;
    return '已生成两分钟有效的一次性模拟码。';
  });
});
by('pair-form').addEventListener('submit',event=>{
  event.preventDefault();
  const nodeId=validPairNode(),challengeId=pairChallenge.value.trim(),code=pairCode.value.trim();
  if(!nodeId||!uuid.test(challengeId)||!/^[0-9]{6}$/.test(code))return;
  return act(async run=>{
    pairCode.value='';pairIssued.textContent='';
    const result=await pairAction(run,{op:'redeem',nodeId,challengeId,code});
    if(!result)return '当前预览不支持模拟配对。';
    if(result.kind!=='paired'||result.nodeId!==nodeId)throw Error('pair');
    clearPairChallenge();clearPairInventory();
    return '模拟配对已完成。';
  });
});
by('pair-revoke').addEventListener('click',()=>{
  const nodeId=validPairNode();
  if(!nodeId||!token||operation||!window.confirm('撤销节点 '+nodeId+' 的模拟配对，并使旧租约失效？'))return;
  return act(async run=>{
    const result=await pairAction(run,{op:'revoke',nodeId});
    if(!result)return '当前预览不支持模拟配对。';
    if(result.kind!=='revoked'||typeof result.revoked!=='boolean')throw Error('pair revoke');
    clearPairChallenge();clearPairInventory();
    return result.revoked?'已撤销配对和旧租约。':'没有可撤销的配对或模拟码。';
  });
});
`;
