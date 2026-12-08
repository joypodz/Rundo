import {createElement as h,Fragment,type ReactElement} from 'react';

export type TimelineChunk={
  phase:string;
  rows:ReadonlyArray<{seq:number;label:string}>;
};

/** The controller supplies validated, display-only status rows for the current task. */
export function TaskTimelineView({chunks}:{chunks:ReadonlyArray<TimelineChunk>}):ReactElement{
  return h(Fragment,null,chunks.map(({phase,rows})=>{
    const first=rows[0],last=rows.at(-1);
    if(!first||!last)return null;
    // Use the original first sequence as the key. Native details keep focus and
    // expanded state during same-task replay; the bridge clears on scope change.
    const id='timeline-steps-'+first.seq;
    return h('details',{id,key:id},
      h('summary',null,phase+' · '+last.label+'（'+rows.length+' 条）'),
      h('ol',null,rows.map(({seq,label})=>h('li',{key:seq},'#'+seq+' '+label))));
  }));
}
