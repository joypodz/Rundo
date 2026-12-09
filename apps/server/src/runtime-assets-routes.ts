import type {Hono} from 'hono';
import {runtimeHtml,runtimeCss,runtimeJs,agentChatHtml,agentChatCss,agentChatScript} from '@rundo/web/runtime-assets';

export function mountRuntimeAssets(app:Hono){
  app.use('/runtime/*',async(c,next)=>{
    c.header('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'");
    c.header('Referrer-Policy','no-referrer');
    c.header('X-Content-Type-Options','nosniff');
    c.header('Cache-Control','no-store');
    return next();
  });
  app.get('/runtime',c=>c.redirect('/runtime/'));
  app.get('/runtime/',c=>c.html(runtimeHtml));
  app.get('/runtime/chat',c=>c.html(agentChatHtml(true)));
  app.get('/runtime/chat.css',c=>c.body(agentChatCss,200,{'Content-Type':'text/css; charset=utf-8'}));
  app.get('/runtime/chat.js',c=>c.body(agentChatScript(true),200,{'Content-Type':'text/javascript; charset=utf-8'}));
  app.get('/runtime/runtime.css',c=>c.body(runtimeCss,200,{'Content-Type':'text/css; charset=utf-8'}));
  app.get('/runtime/runtime.js',c=>c.body(runtimeJs,200,{'Content-Type':'text/javascript; charset=utf-8'}));
}
