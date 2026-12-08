import {createElement as h,type ReactElement} from 'react';

export type ScheduleListProps={
  rows:{id:string;label:string;stoppable:boolean;hasLast:boolean}[];enabled:boolean;
  stop:(id:string)=>void;openLast:(id:string)=>void;
};

/** The schedule and its already-created task have separate actions. */
export function ScheduleListView(view:ScheduleListProps):ReactElement{
  return h('ul',{id:'schedule-items','aria-label':'SQLite 模拟巡检计划'},
    view.rows.map(row=>h('li',{key:row.id},row.label+' ',
      row.stoppable?h('button',{type:'button',disabled:!view.enabled,onClick:()=>view.stop(row.id)},'停止定时任务'):null,
      row.hasLast?h('button',{type:'button',disabled:!view.enabled,onClick:()=>view.openLast(row.id)},'查看上次任务'):null,
    )));
}
