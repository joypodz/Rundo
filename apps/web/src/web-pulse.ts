export const webPulseScript=String.raw`
const pulseOutput=by('web-pulse'),pulseBudget=by('web-pulse-budget');
function clearPulseBudget(){
  pulseBudget.hidden=pulseBudget.disabled=true;
  pulseBudget.textContent='';
}
pulseBudget.addEventListener('click',()=>{
  if(!pulseBudget.hidden&&!pulseBudget.disabled)return openLocalSettings('safety');
});
let pulseController,pulseTimer;
function stopPulse(message='未连接本机预览。'){
  pulseController?.abort();pulseController=undefined;
  if(pulseTimer!==undefined)clearTimeout(pulseTimer);
  pulseTimer=undefined;pulseOutput.textContent=message;clearPulseBudget();
}
async function readPulse(expected){
  if(!expected||token!==expected||document.visibilityState!=='visible')return;
  const active=new AbortController();pulseController=active;
  const timed=setTimeout(()=>{
    active.abort();
    if(pulseController===active&&token===expected){
      pulseOutput.textContent='暂未确认本机预览连接。';clearPulseBudget();
    }
  },2500);
  try{
    const response=await fetch('/v1/web/pulse',{headers:{authorization:'Bearer '+expected},signal:active.signal,
      redirect:'error',cache:'no-store',credentials:'omit'});
    if(pulseController!==active||token!==expected)return;
    if(response.status===401){stopPulse('本机预览令牌未通过验证。');return;}
    if(!response.ok)throw Error('pulse');
    const data=await response.json();
    if(pulseController!==active||token!==expected||active.signal.aborted)return;
    const n=data?.nodes,valid=n===null||n&&[n.online,n.idle,n.busy].every(x=>Number.isInteger(x)&&x>=0&&x<=16)&&n.idle+n.busy<=n.online;
    if(data?.v!==1||data.mode!=='mock-only'||!['sqlite','postgres'].includes(data.storage)||data.billing!=='not-connected'||!valid)
      throw Error('pulse');
    const budget=data.mockBudget;
    clearPulseBudget();
    if(data.storage==='sqlite'&&budget?.unit==='mock-credit'&&budget.timeZone==='UTC'&&
      Number.isSafeInteger(budget.used)&&budget.used>=0&&Number.isInteger(budget.dailyLimit)&&
      budget.dailyLimit>=0&&budget.dailyLimit<=1000){
      pulseBudget.textContent='今日模拟额度（UTC）：'+budget.used+' / '+budget.dailyLimit+' 点';
      pulseBudget.hidden=false;pulseBudget.disabled=Boolean(operation||settingsActive);
    }
    pulseOutput.textContent='本机 Mock 已连接（'+(data.storage==='sqlite'?'SQLite':'PostgreSQL')+'） · '+
      (n===null?'不提供设备状态':'在线模拟设备 '+n.online+'（空闲 '+n.idle+'，忙碌 '+n.busy+'）')+' · 未接入真实计费';
  }catch{
    if(pulseController===active&&token===expected){pulseOutput.textContent='暂未确认本机预览连接。';clearPulseBudget();}
  }finally{
    clearTimeout(timed);
    if(pulseController===active&&token===expected&&document.visibilityState==='visible'){
      pulseController=undefined;pulseTimer=setTimeout(()=>{pulseTimer=undefined;void readPulse(expected);},15000);
    }
  }
}
function startPulse(expected){stopPulse('正在核对本机预览连接…');void readPulse(expected);}
document.addEventListener?.('visibilitychange',()=>{
  if(document.visibilityState==='visible'&&token)startPulse(token);
  else if(token)stopPulse('页面隐藏，已暂停连接检查。');
});
`;
