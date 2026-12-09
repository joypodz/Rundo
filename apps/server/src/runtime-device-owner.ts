import {randomBytes,randomUUID} from 'node:crypto';
import {Hono} from 'hono';
import {bodyLimit} from 'hono/body-limit';
import {z} from 'zod';
import {deviceTunnelCommandKinds,type Principal} from '@rundo/protocol';
import type {TunnelStore} from '@rundo/db/tunnel-store';

const node=z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/);
const lease=z.uuid();
const endpoint='/v1/runtime/devices/leases';
const scoped=z.strictObject({nodeId:node,leaseId:lease});
const action=z.strictObject({nodeId:node,leaseId:lease,requestId:z.uuid(),taskId:z.uuid(),
  kind:z.enum(deviceTunnelCommandKinds)});

export function deviceOwnerRoutes(store:TunnelStore,ledger:Readonly<{get(who:Principal,id:string):{id:string}|undefined|Promise<{id:string}|undefined>}>,
  authenticate:(req:Request)=>Promise<Principal|undefined>){
  const app=new Hono<{Variables:{owner:Principal}}>();
  app.use(endpoint+'*',async(c,next)=>{
    const who=await authenticate(c.req.raw);
    if(!who)return c.json({error:'未授权'},401);
    c.set('owner',Object.freeze({...who}));
    c.header('Cache-Control','no-store');
    c.header('X-Content-Type-Options','nosniff');
    return next();
  });
  app.use(endpoint+'*',bodyLimit({maxSize:4096,onError:c=>c.json({error:'请求过大'},413)}));
  app.get(endpoint,async c=>c.json({devices:await store.ownerStatus(c.get('owner'))}));
  app.get(endpoint+'/:nodeId/:leaseId/tasks/:taskId/readiness',async c=>{
    const scope=scoped.safeParse({nodeId:c.req.param('nodeId'),leaseId:c.req.param('leaseId')});
    const id=z.uuid().safeParse(c.req.param('taskId')),owner=c.get('owner');
    if(!scope.success||!id.success||!await ledger.get(owner,id.data))return c.json({error:'设备任务不可用'},404);
    const readiness=await store.ownerReadiness(owner,scope.data,id.data);
    return readiness?c.json({readiness}):c.json({error:'设备任务不可用'},404);
  });
  app.get(endpoint+'/:nodeId/:leaseId/tasks/:taskId',async c=>{
    const scope=scoped.safeParse({nodeId:c.req.param('nodeId'),leaseId:c.req.param('leaseId')});
    const id=z.uuid().safeParse(c.req.param('taskId'));
    const owner=c.get('owner');
    if(!scope.success||!id.success||!await ledger.get(owner,id.data))return c.json({error:'设备任务不可用'},404);
    const view=await store.ownerTaskStatus(owner,scope.data,id.data);
    // This is a last-reported snapshot, not current reachability or proof of cloud task completion.
    return view?c.json(view):c.json({error:'设备任务不可用'},404);
  });
  app.post(endpoint,async c=>{
    const body=z.strictObject({nodeId:node}).safeParse(await c.req.json().catch(()=>null));
    if(!body.success)return c.json({error:'设备格式无效'},400);
    const scope={nodeId:body.data.nodeId,leaseId:randomUUID()},token=randomBytes(32).toString('hex');
    try{
      const expiresAt=await store.grant(scope,token,c.get('owner'));
      // The token appears only in this exact authenticated creation response.
      return c.json({...scope,token,expiresAt},201);
    }catch{return c.json({error:'无法创建新的设备租约'},409);}
  });
  app.post(endpoint+'/revoke',async c=>{
    const body=scoped.safeParse(await c.req.json().catch(()=>null));
    if(!body.success)return c.json({error:'租约格式无效'},400);
    return await store.revoke(body.data,c.get('owner'))?c.json({revoked:true}):c.json({error:'租约不可用'},404);
  });
  app.post(endpoint+'/commands',async c=>{
    const body=action.safeParse(await c.req.json().catch(()=>null));
    if(!body.success)return c.json({error:'命令格式无效'},400);
    const who=c.get('owner'),value=body.data,task=await ledger.get(who,value.taskId);
    if(!task)return c.json({error:'任务不可用'},404);
    // No task body accepted on the device command route; the underlying task retains its own approval.
    const seq=await store.append({nodeId:value.nodeId,leaseId:value.leaseId},value.kind,task.id,{owner:who,requestId:value.requestId});
    return seq?c.json({seq}):c.json({error:'设备命令未确认'},409);
  });
  return app;
}
