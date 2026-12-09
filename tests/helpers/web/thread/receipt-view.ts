import {createElement as h,type ReactElement} from 'react';

type Group={label:string;rows:string[]};
export type ThreadReceiptProps={groups:Group[]};

/** Read-only, prevalidated receipt metadata. No message bodies, links or actions. */
export function ThreadReceiptView({groups}:ThreadReceiptProps):ReactElement{
  return h('div',{id:'thread-preview-output','aria-live':'polite'},groups.map(group=>
    h('section',{key:group.label,'aria-label':group.label},h('h3',null,group.label),
      group.rows.length?h('ul',null,group.rows.map((row,i)=>h('li',{key:i},row))):h('p',null,'暂无。')),
  ));
}
