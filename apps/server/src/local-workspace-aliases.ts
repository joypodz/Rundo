import {Hono,type Context,type Env} from 'hono';
import type {Principal} from '@rundo/protocol';
import type {WorkspaceAlias} from '@rundo/protocol/local-workspaces';

export type ReadWorkspaceAliases=()=>Promise<WorkspaceAlias[]>;
export function localWorkspaceAliases<E extends Env>(owner:(context:Context<E>)=>Principal,list:ReadWorkspaceAliases){
  const app=new Hono<E>();
  app.get('/v1/mock/local-workspace-aliases',async c=>{
    const who=owner(c);
    if(who.tenant!=='preview'||who.actor!=='owner')return c.json({error:'本机配置不可用'},404);
    try{return c.json({mockOnly:true,workspaces:await list()});}
    catch{return c.json({error:'暂时无法核对本机工作区别名'},503);}
  });
  return app;
}
