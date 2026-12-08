import {createElement as h,Fragment,type ReactElement} from 'react';

export type CatalogRow={title:string;tags:string;auth?:string;fields:string[]};
export type CatalogViewProps={readEnabled:boolean;rows:CatalogRow[];read:()=>void};

/** Only the already-projected declaration labels reach React. This is not an auth form. */
export function CatalogView(view:CatalogViewProps):ReactElement{
  return h(Fragment,null,
    h('button',{id:'catalog-read',type:'button',disabled:!view.readEnabled,onClick:view.read},'读取已登记 Agent'),
    h('div',{id:'catalog-output','aria-live':'polite'},view.rows.length?
      h('ul',null,view.rows.map((row,i)=>h('li',{key:i},
        h('strong',null,row.title),h('div',null,row.tags),
        row.auth?h('div',null,row.auth):null,
        row.fields.length?h('ul',null,row.fields.map((field,j)=>h('li',{key:j},field))):null,
      ))):null),
  );
}
