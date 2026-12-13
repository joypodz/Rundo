import {expect,it} from 'vitest';
import {discoverSessionTools,needsSessionTools,permitsSessionTool,sessionTools,type SessionNode} from '../../packages/core/src/session/policy.ts';

const root:SessionNode={id:'root',rootId:'root',parentId:null,tenant:'tenant',owner:'owner',workspace:'work',
  mode:'orchestrate',depth:0,active:true};
const child:SessionNode={...root,id:'child',parentId:root.id,depth:1};
const sibling:SessionNode={...child,id:'sibling'};
const grandchild:SessionNode={...child,id:'grandchild',parentId:child.id,depth:2};
const nodes=[root,child,sibling,grandchild,{...grandchild,id:'other-workspace',workspace:'other'},
  {...grandchild,id:'invalid-parent',parentId:root.id},{...grandchild,id:'terminal',active:false}];
const lookup=(id:string)=>nodes.find(node=>node.id===id);

it('exposes tools only for enabled orchestration plans below the depth limit',()=>{
  expect(sessionTools(root)).toHaveLength(5);
  expect(sessionTools({...root,mode:'direct'})).toEqual([]);
  expect(sessionTools({...root,active:false})).toEqual([]);
  expect(discoverSessionTools({...root,active:false})).toEqual(sessionTools(root));
  expect(needsSessionTools(child)).toBe(true);
  expect(needsSessionTools(grandchild)).toBe(false);
  expect(discoverSessionTools({...child,depth:0})).toEqual([]);
  expect(sessionTools(grandchild)).toEqual([]);
  expect(permitsSessionTool(child,{tool:'session_spawn',parentId:child.id},lookup)).toBe(true);
  expect(permitsSessionTool(child,{tool:'session_spawn',parentId:root.id},lookup)).toBe(false);
  expect(permitsSessionTool(grandchild,{tool:'session_spawn',parentId:grandchild.id},lookup)).toBe(false);
});

it('checks exact ancestry and rejects loops, cross-workspace calls, and duplicate waits',()=>{
  expect(permitsSessionTool(child,{tool:'session_send',targetId:grandchild.id},lookup)).toBe(true);
  expect(permitsSessionTool(child,{tool:'session_close',targetId:root.id},lookup)).toBe(false);
  expect(permitsSessionTool(child,{tool:'session_read',targetId:sibling.id},lookup)).toBe(false);
  expect(permitsSessionTool(child,{tool:'session_read',targetId:'other-workspace'},lookup)).toBe(false);
  expect(permitsSessionTool(root,{tool:'session_read',targetId:'invalid-parent'},lookup)).toBe(false);
  expect(permitsSessionTool(child,{tool:'session_send',targetId:'terminal'},lookup)).toBe(false);
  expect(permitsSessionTool(child,{tool:'session_await',targetIds:['terminal',grandchild.id],seconds:1},lookup)).toBe(true);
  expect(permitsSessionTool(child,{tool:'session_await',targetIds:[grandchild.id,grandchild.id],seconds:1},lookup)).toBe(false);
});
