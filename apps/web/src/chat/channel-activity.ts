/** A separate metadata subscription. It can update the activity badge,
 * never the active Web conversation, model context or draft. */
export const channelActivityJs=String.raw`
const channelNames={dingtalk:'钉钉',feishu:'飞书',slack:'Slack',telegram:'Telegram'};
let channelEnabled=false,channelSummary,channelWatch,channelOffline=false;
function channelName(item){
  const group=typeof item.groupName==='string'&&item.groupName.length<=32?item.groupName:'群聊';
  return channelNames[item.source]+' · '+(item.audience==='direct'?'私聊':group);
}
function checkChannelSummary(data){
  if(!digest.test(data?.version)||!Array.isArray(data.sources)||!data.sources.length||data.sources.length>4||
    !data.sources.every(x=>Object.hasOwn(channelNames,x))||!Array.isArray(data.counts)||data.counts.length>16||
    !data.counts.every(it=>it&&data.sources.includes(it.source)&&['direct','group'].includes(it.audience)&&
      ['attention','running'].includes(it.lane)&&Number.isSafeInteger(it.count)&&it.count>0))throw Error('channel summary');
}
function channelCount(lane,source,summary=channelSummary){
  return summary?.counts.reduce((n,it)=>n+((!source||it.source===source)&&it.lane===lane?it.count:0),0)||0;
}
function channelAnswer(summary,source,explicit){
  if(!source&&explicit&&summary?.sources.length===1)source=summary.sources[0];
  const name=source?channelNames[source]:'其他渠道';
  if(!channelEnabled||source&&summary&&!summary.sources.includes(source))return {answer:'当前运行端未接入'+name+'。'};
  if(!summary)return {answer:'还没有可确认的渠道状态。'};
  const pending=channelCount('attention',source,summary),busy=channelCount('running',source,summary);
  const status=[pending&&pending+' 项待确认',busy&&busy+' 项在处理'].filter(Boolean).join('，');
  const reconnect=source==='dingtalk'&&summary.dingTalkConnected===false;
  const answer=name+(status?'有 '+status+'。':'暂无待确认或进行中的任务。')+(reconnect?'钉钉正在连接。':'');
  const activity=explicit||pending||busy?{lane:pending?'attention':busy?'running':'history',im:true,source}:undefined;
  return {answer,activity};
}
function syncChannelTabs(){
  const picker=$('channel-filter'),sources=channelSummary?.sources||[];
  picker.hidden=!channelEnabled;
  if(picker.dataset.options!==sources.join(',')||!picker.options.length){
    picker.dataset.options=sources.join(',');
    picker.replaceChildren(new Option('全部来源','all'),new Option('网页','web'),
      ...(sources.length>1?[new Option('全部渠道','im')]:[]),
      ...sources.map(source=>new Option(channelNames[source],source)));
  }
  picker.value=activitySource==='im'&&sources.length===1?sources[0]:activitySource;
  const ding=channelSummary?.dingTalkConnected===false&&['all','im','dingtalk'].includes(activitySource);
  const note=$('source-note');
  note.hidden=!channelEnabled||activitySource==='web'||!channelOffline&&!ding;
  note.textContent=channelOffline?'渠道状态暂时无法更新。':ding?'钉钉连接中。':'';
}
function stopChannels(){
  const old=channelWatch;channelWatch=undefined;
  if(old){clearTimeout(old.timer);old.stop.abort();}
}
function configureChannels(enabled){
  channelEnabled=enabled;
  if(!enabled){
    if(channelWatch||channelSummary){stopChannels();if(activities.open)closeActivity();}
    channelSummary=undefined;channelOffline=false;
  }
  syncChannelTabs();
  if(!enabled||!who||channelWatch||document.hidden)return;
  const session=who,job=channelWatch={stop:new AbortController()};
  const active=()=>channelWatch===job&&same(session)&&!document.hidden;
  async function read(){
    if(!active())return;
    let pause=120;
    try{
      const since=channelSummary?.version;
      const data=await request(session,tasks+'/origins'+(since?'?since='+since:''),undefined,11500,job.stop.signal);
      if(!active())return;
      checkChannelSummary(data);
      const changed=channelOffline||since!==data.version;
      channelSummary=data;channelOffline=false;
      if(changed){syncChannelTabs();syncShell();}
      // A completed item can be replaced by another with the same counts.
      // Refresh only an open, idle panel. Never fetch the task bodies here.
      if(activitySource!=='web'&&activities.open)void loadActivity(false,true);
    }catch(e){
      if(!active())return;
      if(e?.status===401){recover(session,e,'连接已失效。');return;}
      channelOffline=true;syncChannelTabs();pause=5000;
    }
    if(active())job.timer=setTimeout(read,pause);
  }
  void read();
}
document.addEventListener('visibilitychange',()=>{
  if(document.hidden)stopChannels();
  else if(who&&channelEnabled)configureChannels(true);
});
function originStatus(row,withSource=true){
  if(!row.origin)return '';
  const prefix=withSource?channelName(row.origin)+' · ':'';
  if(row.delivery==='sent')return prefix+'原渠道已受理回复'+
    (row.origin.delivered==='answer'?'（含正文）':row.origin.delivered==='status'?'（仅状态）':'');
  if(row.delivery==='reserved')return prefix+'等待确认回传结果';
  if(row.delivery==='review')return prefix+(row.origin.reminderHidden?'回传未确认 · 已收起提醒':'回传待核对，不会重复发送');
  if(row.origin.mode==='manual')return prefix+'在工作台查看投递方式';
  if(!runningStates.has(row.state)&&!row.startApproved)return prefix+'未启动';
  if(!runningStates.has(row.state))return prefix+'等待回传';
  return prefix+(row.origin.mode==='answer'?'完整短回复可发回原私聊':'只回传状态');
}
`;
