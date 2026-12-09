import {createElement as h,Fragment,type ReactElement,type ChangeEvent} from 'react';

export type ScheduleFormFields={prompt:string;seconds:string;runs:string;mode:string};
export type ScheduleFormProps={
  fields:ScheduleFormFields;enabled:boolean;change:(key:keyof ScheduleFormFields,value:string)=>void;
};

/** A presentation-only form; the existing controller validates and submits the Mock draft. */
export function ScheduleFormView({fields,enabled,change}:ScheduleFormProps):ReactElement{
  return h(Fragment,null,
    h('label',{htmlFor:'schedule-prompt'},'定时任务内容'),
    h('textarea',{id:'schedule-prompt',maxLength:3000,rows:2,required:true,value:fields.prompt,
      onChange:(e:ChangeEvent<HTMLTextAreaElement>)=>change('prompt',e.currentTarget.value)}),
    h('label',{htmlFor:'schedule-seconds'},'间隔秒数'),
    h('input',{id:'schedule-seconds',type:'number',min:5,max:86400,step:1,required:true,value:fields.seconds,
      onChange:(e:ChangeEvent<HTMLInputElement>)=>change('seconds',e.currentTarget.value)}),
    h('label',{htmlFor:'schedule-runs'},'最多运行次数'),
    h('input',{id:'schedule-runs',type:'number',min:1,max:8,step:1,required:true,value:fields.runs,
      onChange:(e:ChangeEvent<HTMLInputElement>)=>change('runs',e.currentTarget.value)}),
    h('label',{htmlFor:'schedule-mode'},'巡检方式'),
    h('select',{id:'schedule-mode',disabled:!enabled,value:fields.mode,
      onChange:(e:ChangeEvent<HTMLSelectElement>)=>change('mode',e.currentTarget.value)},
    h('option',{value:'readonly'},'只读 Mock 任务'),h('option',{value:'observe'},'观察：仅留下待复核提议')),
    h('p',{id:'schedule-mode-explanation'},
      fields.mode==='observe'?'仅生成供人工复核的 Mock 提议，不执行任务。':'仅创建本机只读 Mock 任务，不连接真实服务。'),
    h('button',{id:'schedule-save',type:'submit',disabled:!enabled},'添加 Mock 定时任务'),
  );
}
