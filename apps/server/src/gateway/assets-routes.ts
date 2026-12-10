import type {Hono} from 'hono';
import {runtimeHtml,runtimeCss,runtimeJs,agentChatHtml,agentChatCss,agentChatScript,runtimeChatSurface} from '@rundo/web/runtime-assets';

/** Only the production Workspace and conversation routes are installed here. */
export function mountRuntimeAssets(app:Hono,modelChat=false){
  const chat=modelChat?{...runtimeChatSurface,modelChat:true}:runtimeChatSurface;
  const html='text/html; charset=utf-8',css='text/css; charset=utf-8',js='text/javascript; charset=utf-8';
  const assets=[
    ['/',html,runtimeHtml],['/chat',html,agentChatHtml(chat)],
    ['/assets/workspace.css',css,runtimeCss],['/assets/workspace.js',js,runtimeJs],
    ['/assets/chat.css',css,agentChatCss],['/assets/chat.js',js,agentChatScript(chat)],
  ] as const;
  for(const [path,type,body] of assets)app.get(path,c=>{
    c.header('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'");
    c.header('Referrer-Policy','no-referrer');c.header('X-Content-Type-Options','nosniff');c.header('Cache-Control','no-store');
    return c.body(body,200,{'Content-Type':type});
  });
}
