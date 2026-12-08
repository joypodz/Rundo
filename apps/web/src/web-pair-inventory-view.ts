import {createElement as h,Fragment,type ReactElement} from 'react';

export type PairInventoryProps={
  readEnabled:boolean;status:string;rows:{nodeId:string;label:string}[];read:()=>void;
};

/** The read-only inventory is separate from pair codes, session credentials, and grant controls. */
export function PairInventoryView(view:PairInventoryProps):ReactElement{
  return h(Fragment,null,
    h('button',{id:'pair-nodes-read',type:'button',disabled:!view.readEnabled,onClick:view.read},'读取已配对节点'),
    h('p',{id:'pair-nodes-status',role:'status'},view.status),
    h('ul',{id:'pair-nodes-list','aria-label':'模拟节点连接状态'},
      view.rows.map(row=>h('li',{key:row.nodeId},row.nodeId+' · '+row.label))),
  );
}
