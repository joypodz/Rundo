import {createHash,randomUUID} from 'node:crypto';
import {Hono,type Context,type Env} from '../../../../apps/server/test-dependencies.ts';
import {z} from '../../../../apps/server/test-dependencies.ts';
import {Conflict,type Ledger} from '../../../../apps/server/test-dependencies.ts';
import type {Principal} from '../../../../apps/server/test-dependencies.ts';
import {previewWorkbook,workbookMaxBytes} from './mock-workbook.ts';

const read=z.strictObject({previewId:z.uuid()});
const save=read.extend({requestId:z.uuid(),cell:z.string().regex(/^[A-P](?:[1-9]|[1-4][0-9]|50)$/),
  note:z.string().trim().min(1).max(500).refine(note=>note.isWellFormed()&&!note.includes('\0'))});

type Repository={
  [Key in 'mayAnnotateMockWorkbook'|'mockWorkbookNotes'|'writeMockWorkbookNote']:
    (...args:Parameters<Ledger[Key]>)=>ReturnType<Ledger[Key]>|Promise<ReturnType<Ledger[Key]>>;
};

/** Retains only a short-lived identity, hash and visible-cell set, never XLSX bytes or values. */
export function mockWorkbookNoteRoutes<E extends Env>(
  who:(c:Context<E>)=>Principal,
  ledger:Repository,
  now=Date.now,
){
  const app=new Hono<E>(),path='/v1/mock/workbooks/:id';
  const previews=new Map<string,{owner:string;task:string;digest:string;cells:Set<string>;expires:number}>();
  const owner=(c:Context<E>)=>{const {tenant,actor}=who(c);return JSON.stringify([tenant,actor]);};
  const missing=(c:Context<E>)=>c.json({error:'私有任务或当前预览不可用'},404);
  function prune(at:number){for(const [key,value] of previews)if(value.expires<=at)previews.delete(key);}
  app.post(path+'/preview',async c=>{
    const id=z.uuid().safeParse(c.req.param('id'));
    if(!id.success)return missing(c);
    if(c.req.header('Content-Type')!=='application/octet-stream'||c.req.header('Content-Encoding'))
      return c.json({error:'只接收显式选择的本机 XLSX 文件'},415);
    try{
      if(!await ledger.mayAnnotateMockWorkbook(who(c),id.data))return missing(c);
      const bytes=Buffer.from(await c.req.arrayBuffer());
      if(bytes.length>workbookMaxBytes)return c.json({error:'工作簿超过 32 KiB'},413);
      let view:ReturnType<typeof previewWorkbook>;
      try{view=previewWorkbook(bytes);}
      catch{return c.json({error:'工作簿不符合受限预览格式'},400);}
      if(!await ledger.mayAnnotateMockWorkbook(who(c),id.data))return missing(c);
      // Avoid any await between cap check and insertion, including PostgreSQL-backed auth.
      const at=now(),scope=owner(c);prune(at);
      if(previews.size>=64||[...previews.values()].filter(item=>item.owner===scope).length>=8)
        return c.json({error:'本机批注预览数已达上限'},429);
      const previewId=randomUUID();
      const cells=new Set(view.rows.flatMap(row=>row.cells.filter(cell=>!cell.formula).map(cell=>cell.column+row.row)));
      previews.set(previewId,{owner:scope,task:id.data,digest:createHash('sha256').update(bytes).digest('hex'),cells,expires:at+300_000});
      return c.json({...view,previewId});
    }catch{return c.json({error:'暂时无法处理工作簿预览'},503);}
  });
  for(const writing of [false,true]){
    app.post(path+(writing?'/notes':'/notes/read'),async c=>{
      try{
        const id=z.uuid().safeParse(c.req.param('id')),body=await c.req.json();
        const note=writing?save.parse(body):undefined;
        const {previewId}=note??read.parse(body);
        prune(now());const view=previews.get(previewId);
        if(!id.success||!view||view.task!==id.data||view.owner!==owner(c))return missing(c);
        if(note){
          if(!view.cells.has(note.cell))return c.json({error:'此单元格不可批注'},400);
          const result=await ledger.writeMockWorkbookNote(who(c),id.data,view.digest,note);
          return result?c.json(result,result.duplicate?200:201):missing(c);
        }
        const notes=await ledger.mockWorkbookNotes(who(c),id.data,view.digest);
        return notes?c.json({notes}):missing(c);
      }catch(error){
        if(error instanceof z.ZodError||error instanceof SyntaxError)return c.json({error:'工作簿批注格式无效'},400);
        if(error instanceof Conflict)return c.json({error:'批注有冲突或任务已达到上限'},409);
        return c.json({error:'暂时无法处理工作簿批注'},503);
      }
    });
  }
  return app;
}
