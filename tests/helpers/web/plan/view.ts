import {createElement as h,Fragment,type ChangeEvent} from 'react';

export type PlanStepView={id:string;label:string;available:boolean;enabled:boolean;node:'local'|'cloud'};
export type PlanEdit=(id:string,patch:{enabled:boolean}|{node:'local'|'cloud'})=>void;

export function PlanStepsView({steps,editable,edit}:{steps:PlanStepView[];editable:boolean;edit:PlanEdit}){
  return h(Fragment,null,...steps.map(step=>{
    const id='plan-step-'+step.id,disabled=!editable||!step.available;
    return h('p',{key:step.id},
      h('input',{id,type:'checkbox',checked:step.enabled,disabled,
        onChange:(event:ChangeEvent<HTMLInputElement>)=>edit(step.id,{enabled:event.currentTarget.checked})}),
      h('label',{htmlFor:id},step.label+(step.available?'':'（此草案不可用）')),
      h('select',{'aria-label':step.label+'的模拟执行端',value:step.node,disabled,
        onChange:(event:ChangeEvent<HTMLSelectElement>)=>{
          const node=event.currentTarget.value;if(node==='local'||node==='cloud')edit(step.id,{node});
        }},
      h('option',{value:'local'},'本机模拟'),h('option',{value:'cloud'},'云端模拟')),
    );
  }));
}
