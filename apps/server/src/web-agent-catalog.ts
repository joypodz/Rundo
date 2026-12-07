import {Hono} from 'hono';

export function mockAgentCatalog(read:()=>Promise<unknown[]>){
  const app=new Hono();
  app.get('/v1/mock/agents',async c=>{
    try{return c.json({agents:await read(),declarationOnly:true,executionEnabled:false});}
    catch{return c.json({error:'本机 Agent 清单无法安全读取'},503);}
  });
  return app;
}
