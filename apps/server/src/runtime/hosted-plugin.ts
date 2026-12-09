import {enrollHostedPluginRuntime} from './hosted-plugin-enrollment.ts';
import {createRuntimeApp} from './app.ts';
import {openPrivateRuntimeDb} from './local.ts';
import {listenRuntimeLoopback} from './loopback.ts';

export async function startHostedPluginRuntime(input:unknown,databaseUrl?:string,env:NodeJS.ProcessEnv=process.env){
  const enrolled=await enrollHostedPluginRuntime(input,env);
  const db=await openPrivateRuntimeDb(enrolled.directory,databaseUrl);
  try{
    const runtime=createRuntimeApp({db,...enrolled});
    const listener=await listenRuntimeLoopback(runtime,enrolled.port);
    let closing:Promise<void>|undefined;
    return Object.freeze({url:listener.url,close:()=>closing??=listener.close().finally(()=>db.close())});
  }catch(error){db.close();throw error;}
}
