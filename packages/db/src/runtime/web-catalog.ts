import {createHash} from 'node:crypto';
import {resolveWebAction} from '@rundo/core';
import {webExtensionV1,type Principal,type WebExtensionCommand} from '@rundo/protocol';
import type {AcpEnrollment} from './acp-selection.ts';

const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const webScope=(who:Principal,registration:AcpEnrollment)=>
  hash(['web/v1',who.tenant,who.actor,registration.workspace,registration.configurationRevision]);
export const webRevision=(scope:string,version:number)=>hash([scope,version]);
export const stale=()=>Error('扩展目录已变更');
export type CatalogMode='menu'|'manage'|'actions'|'inputs';
export type PackageRow={id:string;manifest:string;choices:string;enabled:number;pinned:number|null;mask:number|null};
export const pageSize=(mode:CatalogMode)=>mode==='menu'?3:12;
export const maxPackages=128;
export const maxPinned=3;

/** Independent, host-owned display state. Never exported in a shared manifest.
 * Existing manifests need no rewrite. The scope lock serializes the pin cap. */
export function pageMigration(prefix:'runtime_'|'rundo_runtime_'){
  return `CREATE TABLE IF NOT EXISTS ${prefix}web_page_state(
    scope TEXT NOT NULL,id TEXT ${prefix==='runtime_'?'':'COLLATE "C"'} NOT NULL,
    pinned INTEGER NOT NULL CHECK(pinned IN (0,1)),mask INTEGER NOT NULL CHECK(mask BETWEEN 0 AND 255),
    PRIMARY KEY(scope,id),FOREIGN KEY(scope,id) REFERENCES ${prefix}web_extensions(scope,id) ON DELETE CASCADE
  );`;
}
export const packageColumns='p.id,p.manifest,p.choices,p.enabled,s.pinned,s.mask';
export const pageJoin=(prefix:'runtime_'|'rundo_runtime_')=>
  `LEFT JOIN ${prefix}web_page_state s ON p.scope=s.scope AND p.id=s.id`;
export const packageOrder=(mode:CatalogMode)=>mode==='menu'?'COALESCE(s.pinned,0) DESC,p.id':'p.id';

// SQLite and PostgreSQL must encode the same revision, validate stored data
// and expose the same narrow metadata. Raw templates only leave on inspection
// or explicit invocation.
export function decodePackage(row:PackageRow|undefined){
  if(!row)throw stale();
  const manifest=webExtensionV1.parse(JSON.parse(row.manifest));
  const choices:unknown=JSON.parse(row.choices);
  if(manifest.id!==row.id||!Array.isArray(choices)||choices.length!==manifest.actions.length||
      !manifest.actions.every((action,i)=>!!resolveWebAction(true,action,choices[i])))throw stale();
  const mask=row.mask??0,pinned=row.pinned===1;
  const steps=manifest.page?.checklist??[];
  if(!Number.isInteger(mask)||mask<0||mask>=2**steps.length||pinned&&(!manifest.page||row.enabled!==1))throw stale();
  const page=manifest.page?{pinned,checked:steps.map((_,i)=>Boolean(mask&(1<<i)))}:undefined;
  return {manifest,choices:choices as number[],enabled:row.enabled===1,page};
}
export function catalogPage(rows:PackageRow[],mode:CatalogMode,revision:string){
  const limit=pageSize(mode);
  const items=rows.slice(0,limit).map(row=>{
    const {manifest,enabled,page}=decodePackage(row);
    const {id,title,version,actions}=manifest;
    const visible=mode==='inputs'?actions.filter(a=>a.type==='draft'&&a.alsoIn==='task.input'):actions;
    if(!visible.length||mode!=='manage'&&!enabled)throw stale();
    return {id,title,version,enabled,...(page?{pinned:page.pinned}:{}),
      actions:visible.map(a=>({id:a.id,label:a.label,type:a.type}))};
  });
  if(mode==='menu'){
    const commands=items.flatMap(item=>item.actions.map(action=>({packageId:item.id,title:item.title,...action})));
    const pages=items.filter(item=>item.pinned).map(({id,title})=>({id,title}));
    return {revision,items:commands.slice(0,limit),more:commands.length>limit||rows.length>limit,
      ...(pages.length?{pages}:{})};
  }
  return {revision,items,...(rows.length>limit?{after:items.at(-1)!.id}:{})};
}

type Existing=Exclude<WebExtensionCommand,{op:'install'}>;
/** Interpret data inside the transaction only. The two stores own SQL, locking
 * and rollback, while all changes to a contribution share this decision. */
export function changePackage(op:Existing,row:PackageRow|undefined){
  const {manifest,choices,enabled,page}=decodePackage(row);
  if(manifest.id!==op.id)throw stale();
  if(op.op==='remove')return {kind:'remove'} as const;
  if(op.op==='enabled')return {kind:'enabled',value:Number(op.enabled)} as const;
  if(op.op==='check'||op.op==='pin'){
    if(!enabled||!page||op.op==='check'&&op.checked.length!==page.checked.length)throw stale();
    const pinned=op.op==='pin'?op.pinned:page.pinned;
    const checked=op.op==='check'?op.checked:page.checked;
    return {kind:'page',reserve:pinned&&!page.pinned,pinned:Number(pinned),
      mask:checked.reduce((bits,tick,i)=>tick?bits|(1<<i):bits,0)} as const;
  }
  const index=manifest.actions.findIndex(item=>item.id===op.action);
  const item=manifest.actions[index];
  if(!item)throw stale();
  if(op.op==='invoke'){
    const result=resolveWebAction(enabled,item,choices[index]!,op.placement);
    if(!result)throw stale();
    return {kind:'invoke',result} as const;
  }
  if(item.type!=='draft'||!item.preference?.choices[op.index])throw stale();
  choices[index]=op.index;
  return {kind:'choose',value:JSON.stringify(choices)} as const;
}

export function installFields(op:Extract<WebExtensionCommand,{op:'install'}>){
  const {manifest}=op;
  return [manifest.id,JSON.stringify(manifest),JSON.stringify(manifest.actions.map(()=>0))] as const;
}
