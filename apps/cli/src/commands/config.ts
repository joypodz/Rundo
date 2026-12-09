import {homedir} from 'node:os';
import {join} from 'node:path';
import {decodeRuntimeConfig,importRuntimeConfig,isRuntimeConfigKey,loadLocalRuntimeConfig,parseRuntimeConfig,runtimeConfigKeys,updateLocalRuntimeConfig} from '@rundo/protocol/runtime-config-file';

const usage=()=>Error('用法：rundo config list | get <键> | set <键> <值 | --stdin> | import <私有绝对路径 | --stdin> | reset');
const listed=['RUNDO_HOME',...runtimeConfigKeys] as const;
const concealed=(key:string)=>key==='RUNDO_DB_URL'||key==='RUNDO_REDIS_URL';
async function stdinText(){
  if(process.stdin.isTTY)throw Error('此操作需要通过非交互标准输入提供配置');
  const chunks:Buffer[]=[];
  let size=0;
  for await(const data of process.stdin){
    const chunk=Buffer.isBuffer(data)?data:Buffer.from(String(data));
    size+=chunk.length;
    if(size>12_288)throw Error('配置输入过大');
    chunks.push(chunk);
  }
  try{return new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks));}
  finally{for(const chunk of chunks)chunk.fill(0);}
}

export async function configCommand(args:readonly string[],env:NodeJS.ProcessEnv=process.env,input=stdinText){
  const [operation,key,value]=args;
  if(operation==='list'&&args.length===1||operation==='get'&&args.length===2&&(isRuntimeConfigKey(key)||key==='RUNDO_HOME')){
    const current=await loadLocalRuntimeConfig(env);
    const record=(name:'RUNDO_HOME'|typeof runtimeConfigKeys[number])=>{
      const environment=env[name]??(name==='RUNDO_REDIS_URL'?env.REDIS_URL:name==='RUNDO_HOME'?env.RUNDO_DAEMON_DIR:undefined);
      const raw=environment??(name==='RUNDO_HOME'?join(homedir(),'.rundo'):current.file[name]);
      return {key:name,source:environment!==undefined?'env':name!=='RUNDO_HOME'&&current.file[name]!==undefined?'file':'default',
        value:raw===undefined?null:concealed(name)?'***':raw};
    };
    return operation==='get'&&(isRuntimeConfigKey(key)||key==='RUNDO_HOME')?record(key):
      {config:listed.map(record)};
  }
  if(operation==='reset'&&args.length===1){
    await updateLocalRuntimeConfig(env,()=>({}));
  }else if(operation==='set'&&args.length===3&&isRuntimeConfigKey(key)&&value!==undefined){
    if(concealed(key)&&value!=='--stdin')throw Error('连接地址可能包含凭据，请使用 --stdin，避免写入命令历史');
    const text=value==='--stdin'?(await input()).replace(/\r?\n$/,''):value;
    const entry=decodeRuntimeConfig({[key]:text});
    await updateLocalRuntimeConfig(env,previous=>({...previous,...entry}));
  }else if(operation==='import'&&args.length===2&&key){
    const imported=key==='--stdin'?parseRuntimeConfig(await input()):await importRuntimeConfig(key);
    await updateLocalRuntimeConfig(env,()=>imported);
  }else throw usage();
  return {saved:true};
}
