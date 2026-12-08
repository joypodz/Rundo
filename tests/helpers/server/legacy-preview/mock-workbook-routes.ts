import {Hono} from '../../../../apps/server/test-dependencies.ts';
import {previewWorkbook,workbookMaxBytes} from './mock-workbook.ts';

/** Mount behind local preview authentication on either storage backend; no ledger access. */
export function mockWorkbookRoutes(){
  const app=new Hono();
  app.post('/v1/mock/workbook-preview',async c=>{
    if(c.req.header('Content-Type')!=='application/octet-stream'||c.req.header('Content-Encoding'))
      return c.json({error:'只接收显式选择的本机 XLSX 文件'},415);
    try{
      const bytes=Buffer.from(await c.req.arrayBuffer());
      if(bytes.length>workbookMaxBytes)return c.json({error:'工作簿超过 32 KiB'},413);
      return c.json(previewWorkbook(bytes));
    }catch{return c.json({error:'工作簿不符合受限预览格式'},400);}
  });
  return app;
}
