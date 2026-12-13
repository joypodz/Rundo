import {mkdir,readFile,rename,writeFile,lstat} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {createSettings} from '@openai/mcp-extensions/server';
import {privateDirectory} from './connection.mjs';

const prefs=z.strictObject({refresh:z.boolean(),starters:z.boolean()});
const defaults={refresh:true,starters:true};
const file='view-preferences-v1.json';
export async function preferences(){
  try{
    const path=join(await privateDirectory(),file);
    const s=await lstat(path);
    if(!s.isFile()||s.uid!==process.getuid?.()||s.size>256)return defaults;
    return prefs.parse(JSON.parse(await readFile(path,'utf8')));
  }catch{return defaults;}
}
export function installSettings(server){
  let queue=Promise.resolve();
  const settings=createSettings({
    server:server.server,
    registerTool(name,options,handler){
      return server.registerTool(name,{...options,_meta:{ui:{visibility:['app']}}},handler);
    }
  });
  settings.register({
    readTool:'rundo.settings_read',updateTool:'rundo.settings_update',
    fields:{
      refresh:{schema:z.boolean(),title:'自动刷新活动',description:'配对后，页面可见时每 10 秒核对一次任务状态。'},
      starters:{schema:z.boolean(),title:'显示起草建议',description:'在空白输入框下显示三个常用任务。'}
    },
    read:preferences,
    update(patch){
      const change=queue.then(async()=>{
        await mkdir(join(homedir(),'.rundo-desktop'),{recursive:true,mode:0o700});
        const root=await privateDirectory();
        const next=prefs.parse({...await preferences(),...patch});
        const temp=join(root,randomUUID()+'.tmp');
        await writeFile(temp,JSON.stringify(next),{flag:'wx',mode:0o600});
        await rename(temp,join(root,file));
        return next;
      });
      queue=change.catch(()=>{});
      return change;
    }
  });
}
