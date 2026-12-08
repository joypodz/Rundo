import {createElement as h,Fragment,type ReactElement} from 'react';

export type WorkspaceAliasViewProps={
  readEnabled:boolean;output:string;read:()=>void;
};

/** Inert presentation; the scoped Mock controller validates and discards replies. */
export function WorkspaceAliasView(view:WorkspaceAliasViewProps):ReactElement{
  return h(Fragment,null,
    h('button',{id:'settings-workspace-read',type:'button',disabled:!view.readEnabled,onClick:view.read},'核对工作区别名'),
    h('pre',{id:'settings-workspace-output',role:'status'},view.output),
  );
}
