import {readFileSync} from 'node:fs';
import {McpServer} from '@modelcontextprotocol/server';
import {StdioServerTransport} from '@modelcontextprotocol/server/stdio';
import {z} from 'zod';
import {connection,pairCode,viewId,draftText,targetId} from './connection.mjs';
import {installSettings,preferences} from './settings.mjs';

const icons=['light','dark'].map(theme=>({
  theme,sizes:['64x64'],mimeType:'image/svg+xml',
  src:'data:image/svg+xml;base64,'+readFileSync(new URL('./assets/rundo-'+theme+'.svg',import.meta.url)).toString('base64')
}));
const server=new McpServer({name:'rundo',title:'Rundo',version:RUNDO_PLUGIN_VERSION,icons});
const local=connection();
const result=structuredContent=>({content:[],structuredContent});
const read={readOnlyHint:true,destructiveHint:false,openWorldHint:false};
const mimeType='text/html;profile=mcp-app';
const html=readFileSync(new URL('./view.html',import.meta.url),'utf8');
const meta={ui:{prefersBorder:false,csp:{connectDomains:[],resourceDomains:[]}},
  'openai/ui':{availableDisplayModes:['fullscreen'],preferredDisplayMode:'fullscreen'}};
for(const [type,name,title] of [['global','home','Rundo'],['thread','activity','Rundo 活动']]){
  const uri='ui://rundo/'+name+'-v'+RUNDO_PLUGIN_VERSION;
  server.registerResource('rundo-'+name,uri,{title,mimeType,_meta:meta},async()=>({
    contents:[{uri,mimeType,text:html.replace('data-surface="home"','data-surface="'+name+'"'),_meta:meta}]
  }));
  server.registerTool('rundo.'+name,{
    title,icons,description:'打开本机工作页，默认离线。',inputSchema:z.strictObject({}),annotations:read,
    _meta:{ui:{visibility:['app'],resourceUri:uri},'openai/ui':{entrypoints:[{type}]}}
  },async()=>result({surface:name,preferences:await preferences()}));
}
function command(name,title,args,run,readonly=false){
  server.registerTool('rundo.'+name,{
    title,description:title,inputSchema:z.strictObject({view:viewId,...args}),
    annotations:{...read,readOnlyHint:readonly},_meta:{ui:{visibility:['app']}}
  },async args=>result(await run(args)));
}
command('pair','用一次性配对码连接本机',{code:pairCode},local.pair);
command('auto','连接已信任的本机 Rundo',{},({view})=>local.auto(view));
command('status','查看配对工作区的活动状态',{},({view})=>local.act(view,'status'),true);
command('open','在本机浏览器中查看活动或核对草稿，草稿需要手动发送',
  {draft:draftText.optional(),target:targetId.optional()},({view,draft,target})=>local.act(view,'open',draft,target));
command('disconnect','断开当前页面',{},({view})=>local.act(view,'disconnect'));
const chatText=draftText.refine(text=>Buffer.byteLength(text.trim())<=6000);
command('chat_submit','在此页面创建待批准的 Rundo 任务',{ref:targetId,text:chatText},
  ({view,ref,text})=>local.chat(view,'chat-submit',{ref,text}));
command('chat_read','读取此配对创建的任务与回复',{ref:targetId,after:z.number().int().min(0).max(128),offset:z.number().int().min(0).max(32000)},
  ({view,ref,after,offset})=>local.chat(view,'chat-read',{ref,after,offset}),true);
command('chat_approve','批准此页面已核对的任务',{ref:targetId,review:targetId},
  ({view,ref,review})=>local.chat(view,'chat-approve',{ref,review}));
installSettings(server);
server.server.onclose=local.close;
process.stdin.once('end',local.close);
await server.connect(new StdioServerTransport());
