import {Hono} from '../../../../apps/server/test-dependencies.ts';
import {z} from '../../../../apps/server/test-dependencies.ts';

const request=z.strictObject({
  v:z.literal(1),operation:z.enum(['count','trim-lines']),
  text:z.string().min(1).max(2000).refine(text=>text.isWellFormed()&&Buffer.byteLength(text)<=8000&&!text.includes('\0')),
});

export function mockFastTextRoutes(){
  const app=new Hono();
  app.post('/v1/mock/fast-text',async c=>{
    try{
      const {operation,text}=request.parse(await c.req.json());
      // Explicit text-only fixture, not a classifier or fallback capable of
      // silently selecting a model, spawning a process or accessing a workspace.
      const lines=text.split(/\r\n|[\r\n]/);
      const result=operation==='count'?{codePoints:[...text].length,lines:lines.length,bytes:Buffer.byteLength(text)}:
        {text:lines.map(x=>x.trimEnd()).join('\n')};
      return c.json({v:1,lane:'mock-text-only',sandboxAllocated:false,modelCalled:false,result});
    }catch(error){
      if(error instanceof z.ZodError||error instanceof SyntaxError)return c.json({error:'模拟快车道只接受明确的短文本操作'},400);
      return c.json({error:'模拟快车道暂时不可用'},503);
    }
  });
  return app;
}
