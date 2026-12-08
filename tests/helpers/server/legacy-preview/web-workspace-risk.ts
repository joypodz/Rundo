import {Hono} from '../../../../apps/server/test-dependencies.ts';
import {assessMockWorkspaceRisk} from '../../../../apps/server/test-dependencies.ts';

export function mockWorkspaceRisk(){
  const routes=new Hono();
  routes.post('/v1/mock/workspace-risk',async c=>{
    try{return c.json(assessMockWorkspaceRisk(await c.req.json()));}
    catch{return c.json({error:'工作区演练请求格式无效'},400);}
  });
  return routes;
}
