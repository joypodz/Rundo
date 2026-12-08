import {randomUUID} from 'node:crypto';
import {Hono,type Context,type Env} from '../../../../apps/server/test-dependencies.ts';
import {z} from '../../../../apps/server/test-dependencies.ts';
import {Conflict,type Ledger} from '../../../../apps/server/test-dependencies.ts';
import {AgentManifest,WebMockAgentDeclaration,type Principal} from '../../../../apps/server/test-dependencies.ts';

export function mockAgentCatalog(read:()=>Promise<unknown[]>){
  const app=new Hono();
  app.get('/v1/mock/agents',async c=>{
    try{return c.json({agents:await read(),declarationOnly:true,executionEnabled:false});}
    catch{return c.json({error:'本机 Agent 清单无法安全读取'},503);}
  });
  return app;
}

const previewRequest=z.strictObject({manifest:z.string().min(1).max(16_384)});
const saveRequest=z.strictObject({previewId:z.uuid()});

/** Web registration saves only owner-scoped declaration metadata, never a CLI manifest. */
export function mockWebAgentDeclarations<E extends Env>(
  who:(c:Context<E>)=>Principal,
  ledger:Pick<Ledger,'mockWebAgentDeclarations'|'saveMockWebAgentDeclaration'>,
  now=Date.now,
){
  const app=new Hono<E>(),path='/v1/mock/web-agent-declarations';
  const pending=new Map<string,{owner:string;expires:number;declaration:WebMockAgentDeclaration}>();
  function prune(at:number){for(const [id,row] of pending)if(row.expires<=at)pending.delete(id);}
  const owner=(c:Context<E>)=>JSON.stringify([who(c).tenant,who(c).actor]);
  const reply=(agents:WebMockAgentDeclaration[])=>({agents,declarationOnly:true,executionEnabled:false,referenceable:false});
  const failure=(c:Context<E>,error:unknown)=>{
    if(error instanceof z.ZodError||error instanceof SyntaxError)return c.json({error:'清单格式无效'},400);
    if(error instanceof Conflict)return c.json({error:'与已有声明冲突或声明数已达上限'},409);
    return c.json({error:'暂时无法读取或保存声明'},503);
  };
  app.get(path,c=>{
    try{return c.json(reply(ledger.mockWebAgentDeclarations(who(c))));}catch(error){return failure(c,error);}
  });
  app.post(path+'/preview',async c=>{
    try{
      const {manifest}=previewRequest.parse(await c.req.json());
      if(Buffer.byteLength(manifest)>16_384||!manifest.isWellFormed())return c.json({error:'清单须为最多 16 KiB 的 UTF-8 JSON'},400);
      const declared=AgentManifest.parse(JSON.parse(manifest));
      if(declared.driver!=='acp'||declared.runtime!=='local')return c.json({error:'Web 仅登记本机 ACP 的模拟声明'},400);
      const {name,driver,runtime,capabilities,authSchema}=declared;
      const declaration=WebMockAgentDeclaration.parse({name,driver,runtime,capabilities,
        ...(authSchema?{authPresentation:{authType:authSchema.authType,
          fields:authSchema.fields.map(({kind,required})=>({kind,required}))}}:{})});
      const at=now(),scope=owner(c);prune(at);
      if(pending.size>=64||[...pending.values()].filter(row=>row.owner===scope).length>=8)
        return c.json({error:'待确认预览数已达上限'},429);
      const previewId=randomUUID(),expires=at+300_000;
      pending.set(previewId,{owner:scope,expires,declaration});
      return c.json({...reply([declaration]),previewId,expiresAt:expires});
    }catch(error){return failure(c,error);}
  });
  app.post(path+'/save',async c=>{
    try{
      const {previewId}=saveRequest.parse(await c.req.json());prune(now());
      const row=pending.get(previewId);
      if(!row||row.owner!==owner(c))return c.json({error:'声明预览不存在或已过期'},404);
      const saved=ledger.saveMockWebAgentDeclaration(who(c),row.declaration);
      return c.json({...saved,declarationOnly:true,executionEnabled:false,referenceable:false},saved.duplicate?200:201);
    }catch(error){return failure(c,error);}
  });
  return app;
}
