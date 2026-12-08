import {createElement as h,Fragment,type ChangeEvent,type ReactElement} from 'react';

type SettingActions={readEnabled:boolean;choiceEnabled:boolean;saveEnabled:boolean;feedback:string;read:()=>void;save:()=>void};
export type DepthPreferenceProps=SettingActions&{value:'1'|'2';change:(choice:string)=>void};
export type TemplatePreferenceProps=SettingActions&{selected:readonly string[];change:(id:string,checked:boolean)=>void};

export function DepthPreferenceView(view:DepthPreferenceProps):ReactElement{
  return h(Fragment,null,
    h('button',{id:'depth-read',type:'button',disabled:!view.readEnabled,onClick:view.read},'读取深度设置'),
    h('label',{htmlFor:'depth-value'},'最大嵌套深度'),
    h('select',{id:'depth-value',value:view.value,disabled:!view.choiceEnabled,
      onChange:(event:ChangeEvent<HTMLSelectElement>)=>view.change(event.currentTarget.value)},
      h('option',{value:'2'},'二级（默认）'),h('option',{value:'1'},'一级')),
    h('button',{id:'depth-save',type:'button',disabled:!view.saveEnabled,onClick:view.save},'保存深度设置'),
    h('p',{id:'depth-current','aria-live':'polite'},view.feedback));
}

const steps=[['inspect','检查任务输入'],['prepare','生成模拟结果'],['check','复核模拟结果']] as const;
export function TemplatePreferenceView(view:TemplatePreferenceProps):ReactElement{
  return h(Fragment,null,
    h('button',{id:'step-pool-read',type:'button',disabled:!view.readEnabled,onClick:view.read},'读取模板设置'),
    steps.map(([id,label])=>h('div',{key:id},h('label',null,
      h('input',{id:'step-pool-'+id,type:'checkbox',checked:view.selected.includes(id),disabled:!view.choiceEnabled,
        onChange:(event:ChangeEvent<HTMLInputElement>)=>view.change(id,event.currentTarget.checked)}),label))),
    h('button',{id:'step-pool-save',type:'button',disabled:!view.saveEnabled,onClick:view.save},'保存模板设置'),
    h('p',{id:'step-pool-current','aria-live':'polite'},view.feedback));
}
