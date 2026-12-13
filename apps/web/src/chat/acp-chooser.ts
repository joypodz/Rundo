import {acpWebContract,type AcpSetting,type AcpOption,type WebAcpRequest,type WebAcpCatalog} from '@rundo/protocol/acp-web';

type Contract=ReturnType<typeof acpWebContract>;
type View<S>={session:S|undefined;generation:number};
type Choice={wire:WebAcpRequest;label:string;expiresAt:number;needsPick?:boolean};
type Preset=Readonly<{model?:AcpSetting;effort?:AcpSetting}>;
type PreferenceEditor=Readonly<{
  remember:(preset:Preset,catalog:WebAcpCatalog|undefined)=>void;
  catalog:(catalog:WebAcpCatalog)=>void;
  quick:()=>boolean;
  chat:()=>boolean;
  leaveContinuous:()=>boolean;
  levels:(source:WebAcpCatalog,selected:AcpOption)=>void;
  levelName:(option:AcpOption)=>string;
}>;
type Fields={
  'acp-status':HTMLElement;
  'executor-name':HTMLElement;
  'acp-models':HTMLElement;
  'acp-efforts':HTMLElement;
  acp:HTMLElement;
  'acp-probe':HTMLButtonElement;
  'acp-default':HTMLButtonElement;
};

/** Only the approved wire values can name a selection, never a caption from a catalogue. */
function review(contract:Contract,value:unknown){
  if(value===undefined)return '';
  const selection=contract.selection(value);
  if(!selection)return null;
  const setting=(p:AcpSetting)=>p.configId+' = '+p.value;
  const permissions={ask:'请求审批 · 工作区内可写，越界操作需要批准。',auto:'帮我审批 · Codex 审查越界操作，可能允许或拒绝。',
    full:'完全访问权限 · 本次任务可读写工作区外的文件、运行命令并联网，本机操作可能不再询问。'};
  return (selection.model?'已固定模型：'+setting(selection.model)+'；推理程度：'+(selection.effort?setting(selection.effort):'Agent 默认')+'。':'Agent 默认模型。')+
    (selection.fast?'已开启快速模式，用量可能增加。':'')+
    (selection.effort?.value==='persistent'?'本次任务使用持续模式。':'')+
    (selection.permission?permissions[selection.permission]:'');
}

/** The page retains the choice on close. A fresh catalogue may invalidate it
 * but must never replace a choice while the receipt is being reconciled. */
function mount<S extends {fake?:boolean}>(contract:Contract,el:<K extends keyof Fields>(name:K)=>Fields[K],
  request:(session:S)=>Promise<unknown>,capture:()=>View<S>,active:(view:View<S>)=>boolean,
  editable:()=>boolean,finish:()=>void,editor?:PreferenceEditor){
  let catalog:WebAcpCatalog|undefined,choice:Choice|undefined;
  let preset:Preset={};
  let defaultChosen=false,enabled=false,ticket=0,busy=false;
  const {same,ids}=contract;
  const status=(text:string)=>{el('acp-status').textContent=text;};
  const mayEdit=()=>enabled&&!busy&&editable();
  function button(parent:HTMLElement,label:string,pressed:boolean,onClick:()=>void){
    const node=document.createElement('button');node.type='button';node.textContent=label;
    node.setAttribute('aria-pressed',String(pressed));node.disabled=!mayEdit();
    const version=ticket,source=catalog;
    node.addEventListener('click',()=>{
      if(!mayEdit()||version!==ticket||source!==catalog||!active(capture())||!parent.contains(node))return;
      if(!source||!editor&&source.expiresAt<=Date.now()){catalog=undefined;render();status('选项已过期，请重新读取并选择。');return;}
      onClick();
    });
    parent.append(node);return node;
  }
  function select(source:WebAcpCatalog,model:AcpOption,effort?:AcpOption,slide=false){
    choice={wire:Object.freeze({catalogId:source.catalogId,model:ids(model),...(effort?{effort:ids(effort)}:{})}),
      expiresAt:source.expiresAt,label:source.agentLabel+' · '+model.name+(effort?' · '+effort.name:'')};
    preset={model:ids(model),...(effort?{effort:ids(effort)}:{})};
    editor?.remember(preset,source);
    updateName();if(!slide)render();status('');
  }
  function updateName(){if(!editor&&(choice||defaultChosen))el('executor-name').textContent=choice?.label??'Agent 默认';}
  function range(source:WebAcpCatalog,selected:AcpOption){
    if(!editor)return;
    const host=editor,parent=el('acp-efforts'),version=ticket;
    const options=source.efforts.filter(item=>item.value!=='persistent');
    const persistent=source.efforts.find(item=>item.value==='persistent');
    if(!options.length||options.length===1&&!persistent){parent.hidden=true;return;}
    const current=preset.effort||source.efforts.find(o=>o.current);
    const isPersistent=!!persistent&&same(current,persistent);
    const index=options.findIndex(o=>same(current,o));
    if(!isPersistent&&index<0){parent.hidden=true;status('原推理档位已不可用，请恢复默认或重新选模型。');return;}
    const strip=document.createElement('div');strip.className='reasoning-strip';
    const slider=document.createElement('input');
    slider.type='range';slider.min='0';slider.max=String(Math.max(1,options.length-1));slider.step='1';
    slider.setAttribute('aria-label','推理程度');
    slider.disabled=!mayEdit()||isPersistent||options.length<2;
    slider.value=String(isPersistent?Math.max(1,options.length-1):index);
    function position(){
      const level=options[slider.valueAsNumber];
      const text=isPersistent?'持续':level?host.levelName(level):'默认';
      slider.setAttribute('aria-valuetext',text);slider.title=text;
      strip.style.setProperty('--level',(slider.valueAsNumber/Number(slider.max))*100+'%');
    }
    position();
    slider.addEventListener('input',()=>{
      const item=options[slider.valueAsNumber];
      if(!item||slider.disabled||!mayEdit()||!active(capture())||ticket!==version||catalog!==source||!parent.contains(slider))return;
      select(source,selected,item,true);position();
    });
    strip.append(slider);parent.append(strip);
    if(persistent){
      const toggle=button(parent,'∞',isPersistent,()=>{
        const next=isPersistent?(options.find(x=>x.current)||options[0]):persistent;
        if(!(isPersistent&&host.leaveContinuous())&&next)select(source,selected,next);
        parent.querySelector('button')?.focus({preventScroll:true});
      });
      toggle.className='persistent-toggle';toggle.setAttribute('aria-label','本次任务持续模式');
      toggle.title=isPersistent?'退出持续模式':'本次任务持续处理，可能增加用量';
      parent.classList.toggle('persistent',isPersistent);
    }
  }
  function render(){
    const models=el('acp-models'),efforts=el('acp-efforts'),source=catalog;
    models.replaceChildren();efforts.replaceChildren();efforts.hidden=true;
    if(editor)efforts.classList.remove('persistent');
    el('acp').hidden=!enabled&&!choice;el('acp-probe').hidden=!enabled;el('acp-probe').disabled=!mayEdit();
    const chat=editor?.chat();
    el('acp-default').disabled=!editable()||busy;el('acp-default').setAttribute('aria-pressed',String(!chat&&!choice));
    if(!enabled||!source||!editor&&source.expiresAt<=Date.now())return;
    const current=editor?preset:choice?.wire.catalogId===source.catalogId?choice.wire:undefined;
    el('acp-default').setAttribute('aria-pressed',String(!chat&&!current?.model));
    for(const model of source.models){
      const row=button(models,editor?model.name:source.agentLabel+' · '+model.name,!chat&&same(current?.model,model),()=>{
        const keep=editor&&!chat&&same(preset.model,model)&&same(source.effortModel,model)?
          source.efforts.find(o=>same(preset.effort,o)):undefined;
        select(source,model,keep);
        if(editor){editor.levels(source,model);return;}
        if(!(source.efforts.length&&same(source.effortModel,model)))finish();
        else el('acp-efforts').querySelector('button')?.focus();
      });
      if(editor)row.title=source.agentLabel+' · '+model.value;
    }
    const selected=source.models.find(m=>current?.model?same(m,current.model):editor&&m.current);
    if(!chat&&selected&&current&&source.efforts.length&&same(selected,source.effortModel)&&
      (!editor||editor.quick()&&source.efforts.length>1)){
      efforts.hidden=false;
      if(editor){range(source,selected);return;}
      for(const effort of source.efforts)button(efforts,effort.name,same(current.effort,effort),()=>{
        select(source,selected,effort);finish();
      });
    }
  }
  async function probe(){
    const view=capture();if(!view.session||!active(view)||!mayEdit())return;
    const mine=++ticket;busy=true;catalog=undefined;if(choice)choice.needsPick=true;
    render();status(editor?'正在读取模型…':'正在读取 Agent 上报的模型，不发送任务…');
    try{
      const data=await request(view.session);
      if(mine!==ticket||!active(view))return;
      const result=contract.catalog(data);
      if(!result||result.expiresAt<=Date.now())throw Error('invalid catalogue');
      catalog=result;editor?.catalog(result);
      status(!result.models.length?'Agent 没有上报可选模型。':editor?'':choice?'请点选模型以使用这次读取的选项。':'请选择模型，或保留 Agent 默认设置。');
    }catch{if(mine===ticket&&active(view))status(editor?'无法读取模型，请检查连接后重试。':'未取得有效选项。不会替你更改模型或提交任务。');}
    finally{if(mine===ticket&&active(view)){busy=false;render();}}
  }
  el('acp-probe').addEventListener('click',probe);
  el('acp-default').addEventListener('click',()=>{
    if(!active(capture())||!editable()||busy||(!enabled&&!choice))return;
    choice=undefined;preset={};defaultChosen=true;editor?.remember(preset,catalog);updateName();render();finish();
  });
  return {
    name:updateName,
    repaint:render,
    loading:()=>busy,
    probe,
    configure(next:Preset,menu?:WebAcpCatalog){
      ++ticket;busy=false;choice=undefined;preset=next;catalog=menu;status('');render();
    },
    invalidate(){if(choice)choice.needsPick=true;catalog=undefined;render();},
    availability(value:boolean){
      enabled=value===true&&!capture().session?.fake;
      if(!enabled){catalog=undefined;if(choice)choice.needsPick=true;}
      render();
    },
    close(){++ticket;enabled=false;busy=false;status('');render();updateName();},
    reset(){catalog=choice=undefined;preset={};++ticket;defaultChosen=enabled=busy=false;},
    sync(){if(!editor||enabled&&(!mayEdit())!==el('acp-probe').disabled)render();},
    read(){
      if(!choice)return undefined;
      if(choice.needsPick||choice.expiresAt<=Date.now())throw Error('expired catalogue');
      return choice.wire;
    },
  };
}

// One contract instance in the static chat, standalone bindings for the workbench and isolated tests.
const contract='('+acpWebContract.toString()+')()';
const bind=(fn:string,scope=contract)=>'('+fn+').bind(null,'+scope+')';
export const acpSelectionReviewJs=bind(review.toString());
export const mountAcpChooserJs=bind(mount.toString());
export const chatAcpJs=`const acpContract=${contract};
const acpSelectionReview=${bind(review.toString(),'acpContract')};
const mountAcpChooser=${bind(mount.toString(),'acpContract')};`;
