import {randomBytes} from 'node:crypto';
import {Hono,type Context,type Env} from '../../../../apps/server/test-dependencies.ts';
import {z} from '../../../../apps/server/test-dependencies.ts';
import {Conflict} from '../../../../apps/server/test-dependencies.ts';
import type {ControlPlane} from './control-plane.ts';
import {ArtifactReferences,type Principal} from '../../../../apps/server/test-dependencies.ts';
import {makeSessionWait,WaitLimit,WaitRequest,type SessionTreeStore} from '../../../../apps/server/src/session-wait.ts';

const version='2025-06-18',leaseMs=300_000;
const rpc=z.strictObject({
  jsonrpc:z.literal('2.0'),
  id:z.union([z.string().min(1).max(128),z.number().int().safe()]).optional(),
  method:z.string().min(1).max(80),params:z.record(z.string(),z.unknown()).optional(),
});
const init=z.object({protocolVersion:z.string().max(30),clientInfo:z.object({
  name:z.string().min(1).max(100),version:z.string().min(1).max(40),
}),capabilities:z.record(z.string(),z.unknown())});
const call=z.object({name:z.string().min(1).max(80),arguments:z.record(z.string(),z.unknown()).optional()});
const spawn=z.strictObject({parentId:z.uuid(),requestId:z.uuid(),prompt:z.string().trim().min(1).max(12_000),artifactRefs:ArtifactReferences.optional()});
const steer=z.strictObject({id:z.uuid(),requestId:z.uuid(),text:z.string().trim().min(1).max(1000)});
const close=z.strictObject({id:z.uuid()});
const span=z.strictObject({id:z.uuid(),after:z.number().int().min(0).safe().default(0)});
const tools=[
  {name:'session_read',description:'Read metadata in this scoped Mock task tree',
    inputSchema:{type:'object',properties:{},additionalProperties:false}},
  {name:'session_trace',description:'Read durable state events for one scoped task',
    inputSchema:{type:'object',properties:{id:{type:'string'},after:{type:'integer',minimum:0}},required:['id'],additionalProperties:false}},
  {name:'session_await',description:'Wait for up to ten seconds on child task state',
    inputSchema:{type:'object',properties:{ids:{type:'array',items:{type:'string'}},seconds:{type:'integer',minimum:0,maximum:10}},
      required:['ids','seconds'],additionalProperties:false}},
];
const inputTool={name:'session_inputs',description:'List metadata for artifacts explicitly granted to a child in this Mock tree',
  inputSchema:{type:'object',properties:{id:{type:'string'}},required:['id'],additionalProperties:false}};
const grantedInputs=z.array(z.object({
  ref:z.string().refine(ref=>ref.startsWith('artifact://')&&z.uuid().safeParse(ref.slice(11)).success),
  name:z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,60}\.(?:txt|log|diff|md|csv)$/),
  bytes:z.number().int().min(1).max(16384),
})).max(8);
const mutationTools=[
  {name:'session_spawn',description:'Request a Mock child; its launch requires separate approval',
    inputSchema:{type:'object',properties:{parentId:{type:'string'},requestId:{type:'string'},prompt:{type:'string'},artifactRefs:{type:'array',maxItems:8,items:{type:'string'}}},
      required:['parentId','requestId','prompt'],additionalProperties:false}},
  {name:'session_send',description:'Queue text steering for an approved running Mock child',
    inputSchema:{type:'object',properties:{id:{type:'string'},requestId:{type:'string'},text:{type:'string'}},
      required:['id','requestId','text'],additionalProperties:false}},
  {name:'session_close',description:'Request cancellation of a scoped Mock child, never of the root',
    inputSchema:{type:'object',properties:{id:{type:'string'}},required:['id'],additionalProperties:false}},
];
type Actions=Pick<ControlPlane,'spawnMockChild'|'submitMockSteer'|'cancel'>;
type Session={tenant:string;actor:string;root:string;expires:number;ready:boolean;abort:AbortController};
type RpcId=string|number|null;
type ReadStore=SessionTreeStore & {
  ownsTask(who:Principal,id:string):boolean|Promise<boolean>;
  trace(who:Principal,id:string,after:number):Array<{seq:number;kind:string;state:string}>|
    Promise<Array<{seq:number;kind:string;state:string}>>;
};

export function sessionMcpRoutes<E extends Env>(ledger:ReadStore,principal:(c:Context<E>)=>Principal,actions?:Actions,now=Date.now,
  inputs?:(who:Principal,id:string)=>unknown[]|undefined|Promise<unknown[]|undefined>,
  direct?:(who:Principal,id:string)=>boolean){
  const app=new Hono<E>();
  const sessions=new Map<string,Session>();
  const wait=makeSessionWait(ledger);
  const revoke=(id:string,session:Session)=>{
    sessions.delete(id);
    session.abort.abort();
  };
  const active=(id:string,session:Session)=>{
    if(sessions.get(id)!==session)return false;
    if(session.expires<=now()){revoke(id,session);return false;}
    return true;
  };
  const path='/v1/mock/tasks/:root/mcp';
  const bound=(c:Context<E>,who:Principal,root:string)=>{
    for(const [id,session] of sessions)if(session.expires<=now())revoke(id,session);
    const key=c.req.header('MCP-Session-Id');
    const session=key?sessions.get(key):undefined;
    if(!session||session.tenant!==who.tenant||session.actor!==who.actor||session.root!==root)return undefined;
    return {key:key!,session};
  };
  app.get(path,c=>c.body(null,405,{Allow:'POST, DELETE'}));
  app.delete(path,c=>{
    const entry=bound(c,principal(c),c.req.param('root'));
    if(!entry)return c.body(null,404);
    revoke(entry.key,entry.session);
    return c.body(null,204);
  });
  app.post(path,async c=>{
    const who=principal(c),root=c.req.param('root');
    const fail=(id:RpcId,code:number,message:string,status:400|404|405|429|200=200)=>
      c.json({jsonrpc:'2.0',id,error:{code,message}},status);
    const ok=(id:RpcId,result:unknown)=>c.json({jsonrpc:'2.0',id,result});
    const content=(id:RpcId,data:unknown)=>ok(id,{content:[{type:'text',text:JSON.stringify(data)}]});
    if(!await ledger.ownsTask(who,root))return fail(null,-32004,'Scoped task unavailable',404);
    let frame:unknown;
    try{frame=await c.req.json();}catch{return fail(null,-32700,'Invalid JSON',400);}
    const checked=rpc.safeParse(frame);
    if(!checked.success)return fail(null,-32600,'Invalid request',400);
    const msg=checked.data,id=msg.id??null;
    const entry=bound(c,who,root);
    if(msg.method==='initialize'){
      if(id===null||c.req.header('MCP-Session-Id')||!init.safeParse(msg.params).success)
        return fail(id,-32602,'Invalid initialization',400);
      const count=[...sessions.values()].filter(s=>s.tenant===who.tenant&&s.actor===who.actor).length;
      if(sessions.size>=32||count>=3)return fail(id,-32029,'Too many scoped sessions',429);
      const token=randomBytes(32).toString('hex');
      sessions.set(token,{...who,root,expires:now()+leaseMs,ready:false,abort:new AbortController()});
      c.header('MCP-Session-Id',token);
      return ok(id,{protocolVersion:version,capabilities:{tools:{}},serverInfo:{name:'rundo-mock',version:'0.1.0'}});
    }
    if(!entry)return fail(id,-32004,'Scoped session unavailable',404);
    const stillActive=()=>active(entry.key,entry.session);
    const revoked=()=>fail(id,-32004,'Scoped session unavailable',404);
    const wire=c.req.header('MCP-Protocol-Version');
    if(wire&&wire!==version)return fail(id,-32602,'Unsupported protocol version',400);
    if(msg.method==='notifications/initialized'&&id===null){
      entry.session.ready=true;return c.body(null,202);
    }
    if(id===null)return c.body(null,202);
    if(msg.method==='ping')return ok(id,{});
    if(!entry.session.ready)return fail(id,-32002,'Session is not initialized');
    const directRoot=direct?.(who,root)===true;
    if(msg.method==='tools/list')return ok(id,{tools:directRoot?tools.slice(0,2):[...tools,...(inputs?[inputTool]:[]),...(actions?mutationTools:[])]});
    if(msg.method!=='tools/call')return fail(id,-32601,'Unknown method');
    const target=call.safeParse(msg.params);
    if(!target.success)return fail(id,-32602,'Invalid tool arguments');
    if(directRoot&&!['session_read','session_trace'].includes(target.data.name))
      return fail(id,-32602,'Child tools are unavailable in direct mode');
    const args=target.data.arguments??{};
    if(target.data.name==='session_read'){
      if(Object.keys(args).length)return fail(id,-32602,'Invalid tool arguments');
      const nodes=await ledger.taskTree(who,root);
      return stillActive()?content(id,{nodes}):revoked();
    }
    if(target.data.name==='session_trace'){
      const range=span.safeParse(args);
      if(!range.success)return fail(id,-32602,'Invalid trace arguments');
      const {id:taskId,after}=range.data;
      if(!(await ledger.taskTree(who,root)).some(node=>node.id===taskId))return fail(id,-32004,'Task is not in this tree');
      if(!stillActive())return revoked();
      const rows=await ledger.trace(who,taskId,after),events=rows.slice(0,50);
      if(!stillActive())return revoked();
      return content(id,{events,nextAfter:events.at(-1)?.seq??after,hasMore:rows.length>50});
    }
    if(target.data.name==='session_inputs'&&inputs){
      const parsed=close.safeParse(args);
      if(!parsed.success)return fail(id,-32602,'Invalid child arguments');
      try{
        const nodes=await ledger.taskTree(who,root);
        if(!stillActive())return revoked();
        if(!nodes.some(node=>node.id===parsed.data.id&&node.depth!==0))return fail(id,-32004,'Child is not in this tree');
        const rows=await inputs(who,parsed.data.id);
        if(!stillActive())return revoked();
        if(!rows)return fail(id,-32004,'Child is not in this tree');
        return content(id,{inputs:grantedInputs.parse(rows)});
      }catch{
        return !stillActive()?revoked():fail(id,-32603,'Artifact metadata unavailable');
      }
    }
    if(target.data.name==='session_await'){
      const input=WaitRequest.safeParse(args);
      if(!input.success)return fail(id,-32602,'Invalid wait arguments');
      try{
        const signal=AbortSignal.any([c.req.raw.signal,entry.session.abort.signal,
          AbortSignal.timeout(Math.max(0,entry.session.expires-now()))]);
        const result=await wait(who,root,input.data,signal);
        if(!stillActive())return revoked();
        return result?content(id,result):fail(id,-32004,'Task is not in this tree');
      }catch(error){
        if(!stillActive())return revoked();
        return error instanceof WaitLimit?fail(id,-32029,'Too many scoped waits',429):fail(id,-32603,'Wait unavailable');
      }
    }
    if(actions){
      const inside=async(taskId:string,allowRoot=false)=>(await ledger.taskTree(who,root))
        .some(node=>node.id===taskId&&(allowRoot||node.depth!==0));
      try{
        if(target.data.name==='session_spawn'){
          const parsed=spawn.safeParse(args);
          if(!parsed.success)return fail(id,-32602,'Invalid child arguments');
          const {parentId,requestId,prompt,artifactRefs}=parsed.data;
          if(!await inside(parentId,true))return fail(id,-32004,'Parent is not in this tree');
          if(!stillActive())return revoked();
          const spawned=actions.spawnMockChild(who,parentId,{requestId,prompt,artifactRefs});
          return spawned?content(id,{childId:spawned.id,duplicate:spawned.duplicate}):
            fail(id,-32004,'Mock child unavailable');
        }
        if(target.data.name==='session_send'){
          const parsed=steer.safeParse(args);
          if(!parsed.success)return fail(id,-32602,'Invalid steering arguments');
          const item=parsed.data;
          if(!await inside(item.id))return fail(id,-32004,'Child is not in this tree');
          if(!stillActive())return revoked();
          const accepted=actions.submitMockSteer(who,item.id,item.requestId,item.text,'delegated');
          return accepted?content(id,accepted):fail(id,-32004,'Mock steering unavailable');
        }
        if(target.data.name==='session_close'){
          const parsed=close.safeParse(args);
          if(!parsed.success)return fail(id,-32602,'Invalid cancellation arguments');
          if(!await inside(parsed.data.id))return fail(id,-32004,'Child is not in this tree');
          if(!stillActive())return revoked();
          const task=await actions.cancel(who,parsed.data.id);
          if(!stillActive())return revoked();
          return task?content(id,{id:task.id,state:task.state}):fail(id,-32004,'Mock child unavailable');
        }
      }catch(error){
        if(error instanceof Conflict||error instanceof z.ZodError)return fail(id,-32009,'Mock operation rejected');
        return fail(id,-32603,'Mock operation unavailable');
      }
    }
    return fail(id,-32602,'Unknown tool name');
  });
  return app;
}
