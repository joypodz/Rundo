import type {Hono} from 'hono';
import {runtimeHtml,runtimeCss,runtimeJs,agentChatHtml,agentChatCss,agentChatScript,runtimeChatSurface} from '@rundo/web/runtime-assets';

export type AssetPreview=Readonly<{
  body(path:string,source:string):string;
  changes(request:Request):Response;
}>;

export function runtimeAssets(modelChat=false){
  const chat=modelChat?{...runtimeChatSurface,modelChat:true}:runtimeChatSurface;
  const html='text/html; charset=utf-8',css='text/css; charset=utf-8',js='text/javascript; charset=utf-8';
  return [
    ['/',html,runtimeHtml],['/chat',html,agentChatHtml(chat)],
    ['/assets/workspace.css',css,runtimeCss],['/assets/workspace.js',js,runtimeJs],
    ['/assets/chat.css',css,agentChatCss],['/assets/chat.js',js,agentChatScript(chat)],
  ] as const;
}

/** The optional live source is supplied only by the development launcher. */
export function mountRuntimeAssets(app:Hono,modelChat=false,preview?:AssetPreview){
  if(preview)app.get('/assets/dev-changes',c=>preview.changes(c.req.raw));
  for(const [path,type,body] of runtimeAssets(modelChat))app.get(path,c=>{
    c.header('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'");
    c.header('Referrer-Policy','no-referrer');c.header('X-Content-Type-Options','nosniff');c.header('Cache-Control','no-store');
    return c.body(preview?.body(path,body)??body,200,{'Content-Type':type});
  });
}
