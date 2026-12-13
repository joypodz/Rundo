import {Hono} from 'hono';
import {z} from 'zod';
import {webExtensionCommand,webManifestProblem,webPackageId,type Principal} from '@rundo/protocol';
import type {WebExtensionStore} from '@rundo/db/runtime-web';
import {localOwnerRequest} from './acp-options.ts';

export type ExtensionStore=WebExtensionStore;
const query=z.union([z.strictObject({id:webPackageId}),z.strictObject({
  mode:z.enum(['manage','actions','menu','inputs']).optional(),after:webPackageId.optional()
})]);

/** Mounted underneath the owner auth and size-limit middleware. Never exposed via MCP. */
export function webExtensionRoutes(store:ExtensionStore){
  const app=new Hono<{Variables:{actor:Principal}}>();
  app.get('/',async c=>{
    if(!localOwnerRequest(c.req.raw))return c.json({error:'仅允许本机页面读取'},403);
    const args=query.safeParse(c.req.query());
    if(!args.success)return c.json({error:'无效的扩展查询'},400);
    const owner=c.get('actor');
    try{
      const v=args.data;
      return c.json('id' in v?await store.inspect(owner,v.id):await store.list(owner,v.mode??'menu',v.after));
    }catch{return c.json({error:'无法读取扩展，请刷新目录。'},409);}
  });
  app.post('/',async c=>{
    if(!localOwnerRequest(c.req.raw,true))return c.json({error:'仅允许本机同源请求'},403);
    if(c.req.header('content-type')?.split(';')[0]!=='application/json')return c.json({error:'仅支持 JSON'},415);
    const command=webExtensionCommand.safeParse(await c.req.json().catch(()=>null));
    if(!command.success){
      const issue=command.error.issues.find(it=>it.path[0]==='manifest');
      return issue?c.json({code:'INVALID_WEB_MANIFEST',...webManifestProblem(issue)},400):
        c.json({error:'请检查扩展格式和内容长度。'},400);
    }
    try{return c.json(await store.apply(c.get('actor'),command.data));}
    catch{return c.json({error:'扩展已变更、被停用、重复或达到上限，请刷新目录。'},409);}
  });
  return app;
}
