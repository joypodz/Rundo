import {createElement as h,Fragment,type ReactElement} from 'react';
import {WorkspaceAction} from './web-workspace-action.ts';

export type TaskBranch={id:string;label:string;current:boolean;children:TaskBranch[]};
export type SettingsChoice={id:string;label:string;panel:string;active:boolean};
export type ArtifactChoice={id:string;actions:{key:string;label:string;pressed?:boolean}[]};

/** The controller provides only validated metadata and handles navigation. */
export function TaskTreeView({branches,open}:{branches:TaskBranch[];open:(id:string)=>void}):ReactElement{
  return h(Fragment,null,...branches.map(row=>h('li',{key:row.id},
    h(WorkspaceAction,{'aria-current':row.current?'true':undefined,onClick:()=>open(row.id)},row.label),
    row.children.length?h('ul',null,h(TaskTreeView,{branches:row.children,open})):null,
  )));
}

export function ArtifactListView({choices,take}:{choices:ArtifactChoice[];take:(id:string,key:string)=>void}){
  return h(Fragment,null,...choices.map(row=>h('li',{key:row.id,className:'rundo-actions'},...row.actions.map(action=>h(WorkspaceAction,{
    key:action.key,'aria-pressed':action.pressed,onClick:()=>take(row.id,action.key),
  },action.label)))));
}

/** Panels and capability checks still belong to the workspace controller. */
export function SettingsNavView({choices,select}:{choices:SettingsChoice[];select:(panel:string)=>void}){
  return h(Fragment,null,...choices.map(row=>h(WorkspaceAction,{
    key:row.panel,id:row.id,'aria-controls':'settings-'+row.panel,
    'aria-pressed':row.active,onClick:()=>select(row.panel),
  },row.label)));
}
