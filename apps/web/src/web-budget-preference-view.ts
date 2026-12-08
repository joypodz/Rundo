import {createElement as h,Fragment,type ChangeEvent,type FormEvent,type ReactElement} from 'react';

export type BudgetPreferenceProps={
  text:string;readEnabled:boolean;choiceEnabled:boolean;saveEnabled:boolean;clearEnabled:boolean;output:string;
  read:()=>void;change:(value:string)=>void;save:()=>void;clear:()=>void;
};

/** Presentation only: values are fictitious Mock credits; no payment or runtime work. */
export function BudgetPreferenceView(view:BudgetPreferenceProps):ReactElement{
  return h(Fragment,null,
    h('button',{type:'button',id:'mock-budget-read',disabled:!view.readEnabled,onClick:view.read},'读取模拟额度'),
    h('form',{id:'mock-budget-form',autoComplete:'off',onSubmit:(event:FormEvent<HTMLFormElement>)=>{
      event.preventDefault();view.save();
    }},
    h('label',{htmlFor:'mock-budget-limit'},'每日模拟点数上限（0–1000）'),
    h('input',{id:'mock-budget-limit',type:'number',min:0,max:1000,step:1,value:view.text,disabled:!view.choiceEnabled,
      onChange:(event:ChangeEvent<HTMLInputElement>)=>view.change(event.currentTarget.value)}),
    h('button',{id:'mock-budget-save',type:'submit',disabled:!view.saveEnabled},'保存模拟额度'),
    h('button',{id:'mock-budget-clear',type:'button',disabled:!view.clearEnabled,onClick:view.clear},'清除模拟额度')),
    h('pre',{id:'mock-budget-output','aria-live':'polite'},view.output));
}
