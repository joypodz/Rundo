import {createElement as h,type ReactElement} from 'react';

export type ScheduleSnapshotProps={rows:string[]};

/** Historical observations only; never mounts a schedule or task action. */
export function ScheduleSnapshotView({rows}:ScheduleSnapshotProps):ReactElement{
  return h('ul',{id:'schedule-snapshot-items','aria-label':'历史巡检快照'},
    rows.map((line,i)=>h('li',{key:i},line)));
}
