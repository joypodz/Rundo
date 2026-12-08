import {createElement as h,Fragment,type ChangeEvent,type ReactElement} from 'react';

export type ApprovalPreferenceMode='inherit'|'strict';
export type ApprovalPreferenceProps={
  mode:ApprovalPreferenceMode;readEnabled:boolean;choiceEnabled:boolean;saveEnabled:boolean;
  feedback:string;read:()=>void;change:(mode:string)=>void;save:()=>void;
};

/** Presentation only. The existing Mock controller owns revisions, authorization and saving. */
export function ApprovalPreferenceView(view:ApprovalPreferenceProps):ReactElement{
  return h(Fragment,null,
    h('button',{id:'web-policy-read',type:'button',disabled:!view.readEnabled,onClick:view.read},'读取审批设置'),
    h('label',{htmlFor:'web-policy-mode'},'新任务审批方式'),
    h('select',{id:'web-policy-mode',disabled:!view.choiceEnabled,value:view.mode,
      onChange:(event:ChangeEvent<HTMLSelectElement>)=>view.change(event.currentTarget.value)},
      h('option',{value:'inherit'},'沿用服务器设置'),
      h('option',{value:'strict'},'每个新任务都要审批')),
    h('button',{id:'web-policy-save',type:'button',disabled:!view.saveEnabled,onClick:view.save},'保存审批设置'),
    h('p',{id:'web-policy-current','aria-live':'polite'},view.feedback),
  );
}
