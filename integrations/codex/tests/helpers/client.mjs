import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {fileURLToPath} from 'node:url';
export const defaultRoot=fileURLToPath(new URL('../../plugins/rundo/',import.meta.url));
export async function startup(home,root=defaultRoot){
  const client=new Client({name:'Rundo verification',version:'1.0.0'});
  const transport=new StdioClientTransport({command:process.execPath,args:[root+'/index.mjs'],cwd:root,
    env:{HOME:home,PATH:'/usr/local/bin:/usr/bin:/bin',LANG:'C.UTF-8'}});
  await client.connect(transport);
  async function call(tool,args={}){
    const r=await client.callTool({name:'rundo.'+tool,arguments:args});
    if(r.isError)throw new Error('Tool declined '+tool);
    return r.structuredContent;
  }
  return {client,call,close:()=>client.close()};
}
