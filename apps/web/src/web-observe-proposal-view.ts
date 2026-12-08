import {createElement as h,type ReactElement} from 'react';

export type ObserveProposalProps={
  rows:{id:string;suggestion:string}[];hasMore:boolean;loaded:boolean;
  dismissEnabled:boolean;dismiss:(id:string)=>void;
};

/** Suggestions stay inert; dismiss is the existing explicit Mock review action. */
export function ObserveProposalView(view:ObserveProposalProps):ReactElement{
  return h('ul',{id:'schedule-observations','aria-label':'待人工复核的模拟观察提议'},
    ...view.rows.map(row=>h('li',{key:row.id},'待人工复核：'+row.suggestion+' ',
      h('button',{type:'button',disabled:!view.dismissEnabled,onClick:()=>view.dismiss(row.id)},'忽略这条观察提议'))),
    view.hasMore?h('li',{key:'more'},'还有观察提议；可忽略已查阅的条目继续看。'):null,
    view.loaded&&!view.rows.length?h('li',{key:'empty'},'暂无待复核的观察提议。'):null,
  );
}
