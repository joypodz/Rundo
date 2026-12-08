import {createElement as h,Fragment,type ChangeEvent,type ReactElement} from 'react';

type ViewActions={readEnabled:boolean;choiceEnabled:boolean;saveEnabled:boolean;feedback:string;read:()=>void;save:()=>void};
export type ActionLimitViewProps=ViewActions&{value:string;change:(value:string)=>void};
export type WatchdogViewProps=ViewActions&{value:boolean;change:(value:boolean)=>void};

/** Pure views: the shared controller owns persisted revisions and Mock-only scope. */
export function ActionLimitView(view:ActionLimitViewProps):ReactElement{
  return h(Fragment,null,
    h('button',{id:'action-limit-read',type:'button',disabled:!view.readEnabled,onClick:view.read},'读取动作配额'),
    h('label',{htmlFor:'action-limit-value'},'每个任务树的动作上限（1–30）'),
    h('input',{id:'action-limit-value',type:'number',min:1,max:30,step:1,value:view.value,disabled:!view.choiceEnabled,
      onChange:(event:ChangeEvent<HTMLInputElement>)=>view.change(event.currentTarget.value)}),
    h('button',{id:'action-limit-save',type:'button',disabled:!view.saveEnabled,onClick:view.save},'保存动作配额'),
    h('p',{id:'action-limit-current','aria-live':'polite'},view.feedback));
}

export function WatchdogView(view:WatchdogViewProps):ReactElement{
  return h(Fragment,null,
    h('button',{id:'watchdog-read',type:'button',disabled:!view.readEnabled,onClick:view.read},'读取保护设置'),
    h('label',null,h('input',{id:'watchdog-value',type:'checkbox',checked:view.value,disabled:!view.choiceEnabled,
      onChange:(event:ChangeEvent<HTMLInputElement>)=>view.change(event.currentTarget.checked)}),'连续三次查询失败时请求停止已知 Mock 执行'),
    h('button',{id:'watchdog-save',type:'button',disabled:!view.saveEnabled,onClick:view.save},'保存保护设置'),
    h('p',{id:'watchdog-current','aria-live':'polite'},view.feedback));
}
