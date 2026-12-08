import {Hono,type Context,type Env} from '../../../../apps/server/test-dependencies.ts';
import {z} from '../../../../apps/server/test-dependencies.ts';
import {Conflict} from '../../../../apps/server/test-dependencies.ts';
import {MockArtifact,type Principal} from '../../../../apps/server/test-dependencies.ts';
import {previewArtifact} from '../../../../apps/server/src/artifact-preview.ts';
import {inspectMockDiff,planMockDiff} from './mock-diff-plan.ts';

type Result<T>=T|Promise<T>;
type Artifacts={
  writeMockArtifact(who:Principal,taskId:string,input:MockArtifact):Result<{ref:string;duplicate:boolean}|undefined>;
  mockArtifacts(who:Principal,taskId:string):Result<unknown[]|undefined>;
  readMockArtifact(who:Principal,id:string):Result<{name:string;text:string}|undefined>;
};
export function artifactRoutes<E extends Env>(store:Artifacts,principal:(c:Context<E>)=>Principal){
  const app=new Hono<E>();
    app.post('/v1/tasks/:id/artifacts',async c=>{
      try{
        const artifact=await store.writeMockArtifact(principal(c),c.req.param('id'),MockArtifact.parse(await c.req.json()));
        return artifact?c.json(artifact,artifact.duplicate?200:201):c.json({error:'预览任务不存在'},404);
      }catch(error){
        if(error instanceof Conflict)return c.json({error:error.message},409);
        if(error instanceof z.ZodError||error instanceof SyntaxError)return c.json({error:'产物格式无效'},400);
        return c.json({error:'暂时无法保存产物'},503);
      }
    });
    app.post('/v1/tasks/:id/diff-plans/blocks',async c=>{
      try{
        const task=z.uuid().parse(c.req.param('id'));
        if(!await store.mockArtifacts(principal(c),task))return c.json({error:'预览任务不存在'},404);
        const blocks=inspectMockDiff(await c.req.json());
        if(blocks===undefined)return c.json({error:'原始文本摘要未匹配'},409);
        if(blocks===null)return c.json({error:'片段选择仅支持前后均不超过 128 行'},400);
        return c.json(blocks);
      }catch(error){
        if(error instanceof z.ZodError||error instanceof SyntaxError)return c.json({error:'模拟差异计划格式无效'},400);
        return c.json({error:'暂时无法生成差异片段'},503);
      }
    });
    app.post('/v1/tasks/:id/diff-plans',async c=>{
      try{
        const task=z.uuid().parse(c.req.param('id'));
        const planned=planMockDiff(await c.req.json());
        if(planned===undefined)return c.json({error:'原始文本或片段选择摘要未匹配'},409);
        if(planned===null)return c.json({error:'没有文本变化'},409);
        const saved=await store.writeMockArtifact(principal(c),task,planned.artifact);
        return saved?c.json({...saved,nextDigest:planned.nextDigest,applied:false,mockOnly:true},saved.duplicate?200:201):
          c.json({error:'预览任务不存在'},404);
      }catch(error){
        if(error instanceof Conflict)return c.json({error:error.message},409);
        if(error instanceof z.ZodError||error instanceof SyntaxError)return c.json({error:'模拟差异计划格式无效或超出限制'},400);
        return c.json({error:'暂时无法保存差异预览'},503);
      }
    });
    app.get('/v1/tasks/:id/artifacts',async c=>{
      const artifacts=await store.mockArtifacts(principal(c),c.req.param('id'));
      return artifacts?c.json({artifacts}):c.json({error:'任务不存在'},404);
    });
    app.get('/v1/artifacts/:id/preview',async c=>{
      const id=z.uuid().safeParse(c.req.param('id'));
      if(!id.success)return c.json({error:'产物不存在'},404);
      const artifact=await store.readMockArtifact(principal(c),id.data);
      if(!artifact)return c.json({error:'产物不存在'},404);
      c.header('X-Content-Type-Options','nosniff');
      c.header('Content-Security-Policy',"default-src 'none'; sandbox");
      c.header('Cache-Control','no-store');
      return c.json(previewArtifact(id.data,artifact.name,artifact.text));
    });
    app.get('/v1/artifacts/:id',async c=>{
      const artifact=await store.readMockArtifact(principal(c),c.req.param('id'));
      if(!artifact)return c.json({error:'产物不存在'},404);
      c.header('X-Content-Type-Options','nosniff');
      c.header('Content-Security-Policy',"default-src 'none'; sandbox");
      c.header('Content-Disposition','attachment; filename="'+artifact.name+'"');
      return c.text(artifact.text);
    });
  return app;
}
