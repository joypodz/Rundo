import {createElement as h,Fragment,type ChangeEvent,type ReactElement} from 'react';

export type ComposerMode='manual'|'direct'|'plan';
export type ComposerPreferenceProps={
  mode:ComposerMode;readEnabled:boolean;choiceEnabled:boolean;planAllowed:boolean;saveEnabled:boolean;
  feedback:string;read:()=>void;change:(mode:string)=>void;save:()=>void;
};

/** Pure presentation, the shared controller validates and stores every change. */
export function ComposerPreferenceView(view:ComposerPreferenceProps):ReactElement{
  return h(Fragment,null,
    h('button',{id:'composer-default-read',type:'button',disabled:!view.readEnabled,onClick:view.read},'读取默认方式'),
    h('label',{htmlFor:'composer-default-mode'},'提交方式'),
    h('select',{id:'composer-default-mode',disabled:!view.choiceEnabled,value:view.mode,
      onChange:(event:ChangeEvent<HTMLSelectElement>)=>view.change(event.currentTarget.value)},
      h('option',{value:'manual'},'普通 Mock'),
      h('option',{value:'direct'},'直连 Mock'),
      h('option',{value:'plan',id:'composer-default-plan-option',disabled:!view.planAllowed},'智能分派草案')),
    h('button',{id:'composer-default-save',type:'button',disabled:!view.saveEnabled,onClick:view.save},'保存默认方式'),
    h('p',{id:'composer-default-current','aria-live':'polite'},view.feedback),
  );
}
