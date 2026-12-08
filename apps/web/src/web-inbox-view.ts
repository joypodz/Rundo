import {createElement as h,Fragment} from 'react';

export type InboxRow={key:string;text:string;open?:()=>unknown};
export type InboxSection={key:string;title:string;rows:InboxRow[];summary?:boolean};

/** Receives validated display rows only. Transport, token, and approvals stay outside React. */
export function InboxView({sections}:{sections:InboxSection[]}){
  const row=(entry:InboxRow)=>entry.open?h('button',{type:'button',onClick:entry.open},entry.text):entry.text;
  return h(Fragment,null,...sections.map(section=>h(Fragment,{key:section.key},
    h('h3',null,section.title),
    section.summary?h(Fragment,null,...section.rows.map(entry=>h(Fragment,{key:entry.key},row(entry)))):
      h('ul',null,...section.rows.map(entry=>h('li',{key:entry.key},row(entry)))),
  )));
}
