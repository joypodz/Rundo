import {enrollHostedPluginRuntime} from './hosted-plugin-enrollment.ts';
import {createRuntimeApp} from './app.ts';
import {openPrivateRuntimeDb} from './local.ts';
import {listenRuntimeLoopback} from './loopback.ts';

export async function startHostedPluginRuntime(input:unknown,databaseUrl?:string,env:NodeJS.ProcessEnv=process.env){
  const enrolled=await enrollHostedPluginRuntime(input,env);
  const db=await openPrivateRuntimeDb(enrolled.directory,databaseUrl).catch(async error=>{await enrolled.closeBroker();throw error;});
  try{
    const runtime=createRuntimeApp({db,...enrolled});
    const listener=await listenRuntimeLoopback(runtime,enrolled.port);
    let closing:Promise<void>|undefined;
    return Object.freeze({url:listener.url,close:()=>closing??=Promise.allSettled([listener.close(),enrolled.closeBroker()]).then(results=>{
      db.close();for(const r of results)if(r.status==='rejected')throw r.reason;
    })});
  }catch(error){try{db.close();}finally{await enrolled.closeBroker();}throw error;}
}
