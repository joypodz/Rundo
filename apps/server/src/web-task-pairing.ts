export const webTaskPairingHtml=`
<section aria-labelledby="pair-heading"><h2 id="pair-heading">Mock 设备配对</h2>
<p>只用于本机模拟；不注册真实设备，也不显示专用连接凭据。</p>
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
function clearPairChallenge(){
  pairCode.value='';pairChallenge.value='';pairIssued.textContent='';
}
function resetPairing(){
  pairNode.value='';clearPairChallenge();
}
function validPairNode(){const id=pairNode.value.trim();return /^[a-z0-9][a-z0-9-]{0,62}$/.test(id)?id:undefined;}
function pairingControls(ready){
  const enabled=Boolean(ready&&validPairNode());
  for(const name of ['pair-status','pair-issue','pair-revoke','pair-redeem'])by(name).disabled=!enabled;
}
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
    clearPairChallenge();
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
    clearPairChallenge();
    return result.revoked?'已撤销配对和旧租约。':'没有可撤销的配对或模拟码。';
  });
});
`;
