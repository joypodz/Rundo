import {createHash} from 'node:crypto';
import {Hono,type Context,type Env} from '../../../../apps/server/test-dependencies.ts';
import {Conflict,type Ledger} from '../../../../apps/server/test-dependencies.ts';
import type {Principal} from '../../../../apps/server/test-dependencies.ts';
import {z} from '../../../../apps/server/test-dependencies.ts';
import {previewArtifact} from '../../../../apps/server/src/artifact-preview.ts';

const path='/v1/tasks/:id/artifacts/:artifact/annotations';
const params=z.object({id:z.uuid(),artifact:z.uuid()});
const annotation=z.strictObject({
  requestId:z.uuid(),previewDigest:z.string().regex(/^[a-f0-9]{64}$/),
  start:z.number().int().min(0).max(8000),end:z.number().int().min(1).max(8000),
  note:z.string().trim().min(1).max(500).refine(v=>v.isWellFormed()&&!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(v)),
});
export function mockReportAnnotationRoutes<E extends Env>(
  who:(c:Context<E>)=>Principal,
  ledger:Pick<Ledger,'mockReportForAnnotation'|'mockReportAnnotations'|'writeMockReportAnnotation'>,
){
  const app=new Hono<E>();
  const missing={error:'私有报告不存在'};
  app.get(path,c=>{
    const pair=params.safeParse(c.req.param());
    if(!pair.success)return c.json(missing,404);
    const {id,artifact}=pair.data;
    try{
      const notes=ledger.mockReportAnnotations(who(c),id,artifact);
      return notes?c.json({notes,mockOnly:true}):c.json(missing,404);
    }catch{return c.json({error:'暂时无法读取本机批注'},503);}
  });
  app.post(path,async c=>{
    const pair=params.safeParse(c.req.param());
    if(!pair.success)return c.json(missing,404);
    const {id,artifact}=pair.data,owner=who(c);
    try{
      const report=ledger.mockReportForAnnotation(owner,id,artifact);
      if(!report)return c.json(missing,404);
      const input=annotation.parse(await c.req.json());
      // Pin to the exact bounded text as displayed by a browser textarea.
      const source=previewArtifact(artifact,report.name,report.text).text.replace(/\r\n?/g,'\n');
      const digest=createHash('sha256').update(source).digest('hex');
      if(digest!==input.previewDigest||input.end>source.length||input.end<=input.start||input.end-input.start>512)
        return c.json({error:'批注选区已失效或超出范围'},409);
      const quote=source.slice(input.start,input.end);
      if(!quote.isWellFormed()||!quote.trim())return c.json({error:'请选择有效的报告文字'},400);
      const saved=ledger.writeMockReportAnnotation(owner,id,artifact,{...input,quote});
      return saved?c.json({...saved,mockOnly:true},saved.duplicate?200:201):c.json(missing,404);
    }catch(error){
      if(error instanceof Conflict)return c.json({error:error.message},409);
      if(error instanceof z.ZodError||error instanceof SyntaxError)return c.json({error:'批注格式无效'},400);
      return c.json({error:'暂时无法保存本机批注'},503);
    }
  });
  return app;
}
